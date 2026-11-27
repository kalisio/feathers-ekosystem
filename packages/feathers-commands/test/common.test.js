import { describe, it, expect } from 'vitest'
import {
  defineCommand, createCommandRegistry, serializeCommand,
  validateCommandInput, toToolDefinition, toToolName, fromToolName
} from '@kalisio/feathers-commands'

const showLayer = {
  name: 'showLayer',
  description: 'Show a layer',
  effects: 'write',
  inputSchema: { type: 'object', properties: { name: { type: 'string' }, zoom: { type: 'boolean', default: false } }, required: ['name'] },
  execute: async (input) => input
}

describe('common', () => {
  it('checks descriptors', () => {
    expect(() => defineCommand(null)).toThrow()
    expect(() => defineCommand({ name: '1bad', description: 'x' })).toThrow()
    expect(() => defineCommand({ name: 'map.show', description: 'x' })).toThrow()
    expect(() => defineCommand({ name: 'test' })).toThrow()
    expect(() => defineCommand({ name: 'test', description: 'x', effects: 'maybe' })).toThrow()
    expect(() => defineCommand({ name: 'test', description: 'x', target: 'mars' })).toThrow()
    expect(() => defineCommand({ name: 'test', description: 'x', execute: 1 })).toThrow()
    expect(() => defineCommand({ name: 'test', description: 'x', inputSchema: { type: 'string' } })).toThrow()
    const command = defineCommand({ name: 'test', description: 'x' })
    expect(command.effects).toBe('write')
    expect(command.target).toBe('server')
    expect(command.inputSchema).toEqual({ type: 'object', properties: {} })
  })
  it('serializes', () => {
    const command = defineCommand(showLayer)
    expect(serializeCommand(command).execute).toBeUndefined()
  })
  it('validates input and applies defaults', () => {
    const command = defineCommand(showLayer)
    const input = { name: 'roads' }
    expect(validateCommandInput(command, input)).toEqual([])
    expect(input.zoom).toBe(false)
    expect(validateCommandInput(command, { zoom: 1 })).toHaveLength(2)
  })
  it('manages a registry', () => {
    const registry = createCommandRegistry([showLayer])
    expect(() => registry.register(showLayer)).toThrow()
    expect(() => createCommandRegistry([showLayer, showLayer])).toThrow()
    registry.register({ name: 'hideLayer', description: 'Hide' })
    expect(registry.list()).toHaveLength(2)
    expect(registry.list(command => command.name === 'hideLayer')).toHaveLength(1)
    expect(registry.has('hideLayer')).toBe(true)
    expect(registry.get('hideLayer').effects).toBe('write')
    expect(registry.unregister('hideLayer')).toBe(true)
    expect(registry.unregister('hideLayer')).toBe(false)
    expect(registry.has('hideLayer')).toBe(false)
  })
  it('converts commands to MCP tools', () => {
    const tool = toToolDefinition('kano', defineCommand(Object.assign({}, showLayer, { outputSchema: { type: 'object' } })))
    expect(tool.name).toBe('kano_showLayer')
    expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: false })
    expect(tool.outputSchema).toEqual({ type: 'object' })
    expect(() => toToolName('k', 'x'.repeat(100))).toThrow('exceeds')
    expect(() => toToolName('k.o', 'x')).toThrow('provider key')
    expect(() => toToolName('k', 'x-y')).toThrow('command name')
  })
  it('decodes tool names', () => {
    expect(fromToolName('kano_showLayer', ['kano', 'other'])).toEqual({ providerKey: 'kano', commandName: 'showLayer' })
    // The longest provider key wins when keys share a prefix
    expect(fromToolName('kano_ext_list', ['kano', 'kano_ext'])).toEqual({ providerKey: 'kano_ext', commandName: 'list' })
    expect(fromToolName('unknown_list', ['kano'])).toBe(null)
    expect(fromToolName('kano_bad--name', ['kano'])).toBe(null)
  })
})
