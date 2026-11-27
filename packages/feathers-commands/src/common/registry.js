import _ from 'lodash'
import { defineCommand } from './descriptor.js'

// A registry of commands indexed by name
export function createCommandRegistry (initialDescriptors = []) {
  const commands = new Map()

  const registry = {
    register (descriptor) {
      const command = defineCommand(descriptor)
      if (commands.has(command.name)) throw new Error(`Command ${command.name} is already registered`)
      commands.set(command.name, command)
      return command
    },
    unregister (name) {
      return commands.delete(name)
    },
    has (name) {
      return commands.has(name)
    },
    get (name) {
      return commands.get(name)
    },
    list (filter) {
      const commandList = Array.from(commands.values())
      return filter ? _.filter(commandList, filter) : commandList
    }
  }
  _.forEach(initialDescriptors, descriptor => registry.register(descriptor))
  return registry
}
