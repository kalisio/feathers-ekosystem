import _ from 'lodash'
import { describe, it, expect, beforeEach } from 'vitest'
import { feathers } from '@feathersjs/feathers'
import {
  registerCommandsService, registerCommandClientsService, publishCommandClientsService, publishCommandsService,
  getClientChannelName, getUserChannelName
} from '@kalisio/feathers-commands/server'
import { createCommandRegistry } from '@kalisio/feathers-commands'
import { createCommandClient } from '@kalisio/feathers-commands/client'

// Application whose channels record the connections joining them, as no real-time transport is used here
function createApp () {
  const app = feathers()
  app.channels = {}
  app.channel = (name) => {
    if (!app.channels[name]) {
      const connections = new Set()
      app.channels[name] = { connections, join: (connection) => connections.add(connection), leave: (connection) => connections.delete(connection) }
    }
    return app.channels[name]
  }
  const registry = createCommandRegistry([{
    name: 'zoom',
    description: 'Zoom the map of the user',
    target: 'client',
    inputSchema: { type: 'object', properties: { level: { type: 'number' } } }
  }])
  const clientsService = registerCommandClientsService(app)
  registerCommandsService(app, { registry, clients: clientsService, timeout: 200 })
  return app
}

// Client service of a user over its connection, as provided by a real-time transport
function createClientService (app, userId, connection) {
  const params = { user: { _id: userId }, connection }
  const clientsService = app.service('command-clients')
  return {
    create: (data) => clientsService.create(data, params),
    patch: (id, data) => clientsService.patch(id, data, params),
    // Target events are published to the user
    on: (event, listener) => clientsService.on(event, (data) => { if (data.userId === userId) listener(data) }),
    removeListener: (event, listener) => clientsService.removeListener(event, listener)
  }
}

describe('clients', () => {
  let app, clientsService
  const user = { _id: 'u1' }
  const params = (connection) => ({ user, connection })

  beforeEach(async () => {
    app = createApp()
    await app.setup()
    clientsService = app.service('command-clients')
  })

  it('names client channels', () => {
    expect(getClientChannelName('c1')).toBe('clients/c1')
  })

  it('registers clients of a user and makes the last one the target', async () => {
    const targets = []
    clientsService.on('target', event => targets.push(event))
    expect(await clientsService.create({ id: 'c1' }, params('connection1'))).toEqual({ id: 'c1', userId: 'u1', target: true })
    expect(app.channels['clients/c1'].connections.has('connection1')).toBe(true)
    // A new client becomes the target
    expect(await clientsService.create({ id: 'c2' }, params('connection2'))).toMatchObject({ id: 'c2', target: true })
    // Unless it asks otherwise, eg when registering again
    expect(await clientsService.create({ id: 'c3', target: false }, params('connection3'))).toMatchObject({ id: 'c3', target: false })
    expect(_.map(await clientsService.find({ user }), 'target')).toEqual([false, true, false])
    expect(await clientsService.patch('c1', { target: true }, { user })).toMatchObject({ id: 'c1', target: true })
    expect(clientsService.getTarget('u1')).toEqual({ id: 'c1', userId: 'u1', target: true })
    expect(targets).toEqual([{ userId: 'u1', id: 'c1' }, { userId: 'u1', id: 'c2' }, { userId: 'u1', id: 'c1' }])
    // A client registering again on the same connection is not a conflict
    expect(await clientsService.create({ id: 'c3', target: false }, params('connection3'))).toMatchObject({ id: 'c3', target: false })
  })

  it('protects clients', async () => {
    await expect(clientsService.create({ id: 'c1' }, { connection: 'connection1' })).rejects.toMatchObject({ name: 'NotAuthenticated' })
    await expect(clientsService.create({ id: 'c1' }, { user })).rejects.toMatchObject({ name: 'BadRequest' })
    await expect(clientsService.create({}, params('connection1'))).rejects.toMatchObject({ name: 'BadRequest' })
    await clientsService.create({ id: 'c1' }, params('connection1'))
    // The ID is used by another connection, eg a duplicated browser tab, or by another user
    await expect(clientsService.create({ id: 'c1' }, params('connection2'))).rejects.toMatchObject({ name: 'Conflict' })
    await expect(clientsService.create({ id: 'c1' }, { user: { _id: 'u2' }, connection: 'connection1' })).rejects.toMatchObject({ name: 'Conflict' })
    // A user can only access its own clients
    await expect(clientsService.get('c1', { user: { _id: 'u2' } })).rejects.toMatchObject({ name: 'NotFound' })
    await expect(clientsService.patch('c1', { target: true }, { user: { _id: 'u2' } })).rejects.toMatchObject({ name: 'NotFound' })
    expect(await clientsService.find({ user: { _id: 'u2' } })).toEqual([])
    expect(await clientsService.get('c1', { user })).toMatchObject({ id: 'c1', target: true })
    await expect(clientsService.patch('c1', { target: false }, { user })).rejects.toMatchObject({ name: 'BadRequest' })
  })

  it('falls back to the most recently used client when the target disconnects or logs out', async () => {
    await clientsService.create({ id: 'c1' }, params('connection1'))
    await clientsService.create({ id: 'c2' }, params('connection2'))
    await clientsService.create({ id: 'c3' }, params('connection3'))
    await clientsService.patch('c1', { target: true }, { user })
    // The target logs out, c3 being the most recently registered client
    app.emit('logout', {}, { connection: 'connection1' })
    expect(clientsService.getTarget('u1')).toMatchObject({ id: 'c3' })
    expect(app.channels['clients/c1'].connections.size).toBe(0)
    // Another client disconnects, the target remains
    app.emit('disconnect', 'connection2')
    expect(clientsService.getTarget('u1')).toMatchObject({ id: 'c3' })
    app.emit('disconnect', 'connection3')
    expect(clientsService.getTarget('u1')).toBe(null)
    expect(await clientsService.find({ user })).toEqual([])
    // Nothing happens for connections without clients
    app.emit('disconnect', 'connection4')
    app.emit('logout', {}, {})
    await clientsService.teardown()
  })

  it('sends client commands to the target client only', async () => {
    const commandsService = app.service('commands')
    await expect(commandsService.create({ name: 'zoom', arguments: { level: 5 } }, { user })).rejects.toMatchObject({ name: 'Unavailable' })
    await clientsService.create({ id: 'c1' }, params('connection1'))
    await clientsService.create({ id: 'c2', target: false }, params('connection2'))
    let receivedCommand
    commandsService.once('command', command => {
      receivedCommand = command
      commandsService.patch(command.id, { result: 'zoomed' }, { user })
    })
    expect(await commandsService.create({ name: 'zoom', arguments: { level: 5 } }, { user })).toEqual({ name: 'zoom', result: 'zoomed' })
    expect(receivedCommand).toMatchObject({ userId: 'u1', clientId: 'c1', name: 'zoom' })
  })

  it('publishes events to users and commands to their target client', () => {
    const publishers = {}
    const service = { publish: (event, publisher) => { if (publisher) publishers[event] = publisher; else publishers.all = event } }
    const channelApp = { channel: (name) => `channel:${name}` }
    publishCommandClientsService(channelApp, service)
    expect(publishers.target({ userId: 'u1', id: 'c1' })).toBe('channel:users/u1')
    expect(publishers.all({ id: 'c1' }, { params: { user: { _id: 'u2' } } })).toBe(`channel:${getUserChannelName('u2')}`)
    expect(publishers.all({ id: 'c1' }, { params: {} })).toBe(null)
    publishCommandsService(channelApp, service)
    expect(publishers.command({ userId: 'u1', clientId: 'c1' })).toBe('channel:clients/c1')
    expect(publishers.command({ userId: 'u1' })).toBe('channel:users/u1')
    // Without real-time transport there is nothing to publish
    publishCommandClientsService(channelApp, {})
  })

  it('registers a client and follows the target', async () => {
    const storage = new Map()
    const sessionStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) }
    const firstChanges = []
    const firstClient = createCommandClient(createClientService(app, 'u1', 'connection1'), {
      storage: sessionStorage, onTargetChanged: isTarget => firstChanges.push(isTarget)
    })
    expect(firstClient.getId()).toMatch(/^[0-9a-f]{32}$/)
    expect(storage.get('command-client-id')).toBe(firstClient.getId())
    await firstClient.register()
    expect(firstClient.isTarget()).toBe(true)
    // A duplicated window has the same stored ID and gets a new one
    const secondClient = createCommandClient(createClientService(app, 'u1', 'connection2'), { storage: sessionStorage })
    expect(secondClient.getId()).toBe(firstClient.getId())
    await secondClient.register()
    expect(secondClient.getId()).not.toBe(firstClient.getId())
    expect(secondClient.isTarget()).toBe(true)
    expect(firstClient.isTarget()).toBe(false)
    // Registering again, eg on reconnection, keeps the target
    await firstClient.register()
    expect(firstClient.isTarget()).toBe(false)
    await firstClient.makeTarget()
    expect(firstClient.isTarget()).toBe(true)
    expect(secondClient.isTarget()).toBe(false)
    expect(firstChanges).toEqual([true, false, true])
    firstClient.stop()
    secondClient.stop()
  })

  it('logs registration errors', async () => {
    const errors = []
    const failingService = { on () {}, removeListener () {}, create: async () => { throw new Error('Offline') } }
    const client = createCommandClient(failingService, { target: false, logger: { error: (message) => errors.push(message) } })
    await client.register()
    expect(client.isTarget()).toBe(false)
    expect(errors).toEqual(['Cannot register command client'])
  })
})
