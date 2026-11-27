import _ from 'lodash'
import { createCommandRegistry, validateCommandInput } from '../common/index.js'

const MAX_SERIALIZATION_DEPTH = 32

// Make a result JSON-safe: dates become ISO strings, functions, class instances and cycles are dropped
export function serializeResult (value, visitedObjects = new WeakSet(), depth = 0) {
  if (_.isNil(value)) return value
  if (_.isFunction(value) || _.isSymbol(value)) return undefined
  if (!_.isObject(value)) return value
  if (_.isFunction(value.toISOString)) return value.toISOString()
  if (depth > MAX_SERIALIZATION_DEPTH || visitedObjects.has(value)) return undefined
  visitedObjects.add(value)
  if (_.isArray(value)) return _.map(value, item => serializeResult(item, visitedObjects, depth + 1))
  if (!_.isPlainObject(value)) return undefined
  return _.omitBy(_.mapValues(value, child => serializeResult(child, visitedObjects, depth + 1)), _.isUndefined)
}

// Listen to the client commands sent to this client by the commands service,
// only the commands declared in the given descriptors (or registry) can be executed.
// options.execute(descriptor, input) runs a command in the client, eg by calling a method of the active component.
// Returns a function to stop listening.
export function listenClientCommands (commandsService, options = {}) {
  const { execute, logger = console } = options
  if (!_.isFunction(execute)) throw new Error('Listening to client commands requires an execute function')
  const registry = options.registry || createCommandRegistry(options.descriptors)
  async function onCommand (command) {
    let outcome
    try {
      const descriptor = registry.get(command.name)
      if (_.get(descriptor, 'target') !== 'client') throw new Error(`Unknown client command ${command.name}`)
      const input = _.assign({}, command.arguments)
      const validationErrors = validateCommandInput(descriptor, input)
      if (!_.isEmpty(validationErrors)) throw new Error(`Invalid input for command ${command.name}: ${_.join(validationErrors, ', ')}`)
      const result = await execute(descriptor, input)
      outcome = { result: _.defaultTo(serializeResult(result), null) }
    } catch (error) {
      outcome = { error: error.message || 'Command failed' }
    }
    try {
      await commandsService.patch(command.id, outcome)
    } catch (error) {
      // Another client of the same user might have answered first
      if (error.name !== 'NotFound') logger.error('Cannot send client command outcome', error)
    }
  }
  commandsService.on('command', onCommand)
  return () => commandsService.removeListener('command', onCommand)
}
