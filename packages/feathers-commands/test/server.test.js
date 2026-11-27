import { describe, it, expect, beforeEach } from 'vitest'
import { feathers } from '@feathersjs/feathers'
import express, { rest, json, errorHandler } from '@feathersjs/express'
import {
  registerCommandsService, publishCommandsService, getUserChannelName
} from '@kalisio/feathers-commands/server'
import { createCommandRegistry } from '@kalisio/feathers-commands'
import { listenClientCommands, serializeResult } from '@kalisio/feathers-commands/client'

function createApp () {
  const app = express(feathers())
  app.use(json())
  app.configure(rest())
  const registry = createCommandRegistry([{
    name: 'count',
    description: 'Count',
    effects: 'read',
    inputSchema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] },
    execute: async (input, context) => ({ value: input.value + 1, user: context.params.user })
  }, {
    name: 'noop',
    description: 'No executor',
    effects: 'read'
  }, {
    name: 'zoom',
    description: 'Zoom the map of the user',
    target: 'client',
    inputSchema: { type: 'object', properties: { level: { type: 'number' } } }
  }])
  registerCommandsService(app, { registry, timeout: 200 })
  // Permissions are checked by the application, eg with its own authorisation hook
  app.service('commands').hooks({
    before: {
      create: [async (context) => {
        if (context.params.forbidden) throw new Error('Forbidden')
      }]
    }
  })
  app.use(errorHandler({ logger: false }))
  return { app, registry }
}

describe('server', () => {
  let app
  beforeEach(async () => {
    app = createApp().app
    await app.setup()
  })
  it('lists and gets commands', async () => {
    const commands = await app.service('commands').find({})
    expect(commands.map(command => command.name)).toEqual(['count', 'noop', 'zoom'])
    expect(await app.service('commands').find({ query: { effects: 'write' } })).toHaveLength(1)
    expect(await app.service('commands').find({ query: { target: 'client' } })).toHaveLength(1)
    expect((await app.service('commands').get('count')).execute).toBeUndefined()
    await expect(app.service('commands').get('unknown')).rejects.toMatchObject({ name: 'NotFound' })
  })
  it('executes commands', async () => {
    const response = await app.service('commands').create({ name: 'count', arguments: { value: 1 } }, { user: { _id: 'u1' } })
    expect(response).toEqual({ name: 'count', result: { value: 2, user: { _id: 'u1' } } })
    await expect(app.service('commands').create({ name: 'count', arguments: {} })).rejects.toMatchObject({ name: 'BadRequest' })
    await expect(app.service('commands').create({ name: 'count', arguments: { value: 1 } }, { forbidden: true })).rejects.toThrow('Forbidden')
    await expect(app.service('commands').create({ name: 'noop' })).rejects.toMatchObject({ name: 'NotImplemented' })
  })
  it('runs a command over REST', async () => {
    const server = await app.listen(0)
    const baseUrl = `http://localhost:${server.address().port}`
    try {
      const response = await fetch(`${baseUrl}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'count', arguments: { value: 2 } })
      })
      expect(await response.json()).toEqual({ name: 'count', result: { value: 3 } })
      const listResponse = await fetch(`${baseUrl}/commands`)
      expect(await listResponse.json()).toHaveLength(3)
      const invalidResponse = await fetch(`${baseUrl}/commands`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'count' }) })
      expect(invalidResponse.status).toBe(400)
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })
  it('names user channels', () => {
    expect(getUserChannelName('u1')).toBe('users/u1')
  })
  it('sends client commands to the user and waits for the outcome', async () => {
    const commandsService = app.service('commands')
    const executed = []
    // Listener answers as the same user, simulating its browser
    const clientService = {
      on: (event, listener) => commandsService.on(event, listener),
      removeListener: (event, listener) => commandsService.removeListener(event, listener),
      patch: (id, data) => commandsService.patch(id, data, { user: { _id: 'u1' } })
    }
    const stopListening = listenClientCommands(clientService, {
      registry: commandsService.registry,
      execute: async (descriptor, input) => {
        executed.push([descriptor.name, input])
        if (input.level > 20) throw new Error('Too deep')
        return { level: input.level, at: new Date(0) }
      }
    })
    const user = { _id: 'u1' }
    const response = await commandsService.create({ name: 'zoom', arguments: { level: 5 } }, { user })
    expect(response).toEqual({ name: 'zoom', result: { level: 5, at: '1970-01-01T00:00:00.000Z' } })
    await expect(commandsService.create({ name: 'zoom', arguments: { level: 25 } }, { user })).rejects.toThrow('Too deep')
    stopListening()
    await expect(commandsService.create({ name: 'zoom' }, { user })).rejects.toMatchObject({ name: 'Timeout' })
    expect(executed).toHaveLength(2)
  })
  it('lets clients only run declared client commands', async () => {
    const patches = []
    const clientService = { on: (event, listener) => { clientService.listener = listener }, removeListener () {}, patch: async (id, data) => patches.push(data) }
    listenClientCommands(clientService, { registry: app.service('commands').registry, execute: async () => 'done' })
    await clientService.listener({ id: '1', name: 'count', arguments: { value: 1 } })
    await clientService.listener({ id: '2', name: 'zoom', arguments: { level: 'deep' } })
    await clientService.listener({ id: '3', name: 'zoom', arguments: {} })
    expect(patches).toEqual([{ error: 'Unknown client command count' }, { error: 'Invalid input for command zoom: /level must be number' }, { result: 'done' }])
  })
  it('protects client commands', async () => {
    const commandsService = app.service('commands')
    await expect(commandsService.create({ name: 'zoom' }, {})).rejects.toMatchObject({ name: 'NotAuthenticated' })
    let pendingId
    commandsService.once('command', command => { pendingId = command.id })
    const pending = commandsService.create({ name: 'zoom' }, { user: { _id: 'u1' } })
    await new Promise(resolve => setTimeout(resolve, 10))
    await expect(commandsService.patch(pendingId, { result: 1 }, { user: { _id: 'u2' } })).rejects.toMatchObject({ name: 'NotFound' })
    expect(await commandsService.get(pendingId, { user: { _id: 'u1' } })).toEqual({ id: pendingId, userId: 'u1', name: 'zoom' })
    await expect(commandsService.get(pendingId, { user: { _id: 'u2' } })).rejects.toMatchObject({ name: 'NotFound' })
    await expect(commandsService.patch(pendingId, { result: 1 }, {})).rejects.toMatchObject({ name: 'NotAuthenticated' })
    await commandsService.patch(pendingId, { error: 'Failed' }, { user: { _id: 'u1' } })
    await expect(pending).rejects.toThrow('Failed')
    await commandsService.teardown()
  })
  it('publishes events to users only', () => {
    const publishers = {}
    const service = { publish: (event, publisher) => { if (publisher) publishers[event] = publisher; else publishers.all = event } }
    const channelApp = { channel: (name) => `channel:${name}` }
    publishCommandsService(channelApp, service)
    expect(publishers.command({ userId: 'u1' })).toBe('channel:users/u1')
    expect(publishers.all({ name: 'count' }, { params: { user: { _id: 'u2' } } })).toBe('channel:users/u2')
    expect(publishers.all({ name: 'count' }, { params: {} })).toBe(null)
    // Without real-time transport there is nothing to publish
    publishCommandsService(channelApp, {})
  })
  it('serializes results', () => {
    const cyclic = { a: 1 }
    cyclic.self = cyclic
    class Instance {}
    expect(serializeResult(cyclic)).toEqual({ a: 1 })
    expect(serializeResult([() => 1, new Instance(), { toISOString: () => 'iso' }])).toEqual([undefined, undefined, 'iso'])
    expect(serializeResult(null)).toBe(null)
  })
})
