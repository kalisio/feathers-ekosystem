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

// Random ID of a client, crypto.randomUUID() being only available in secure contexts
function generateClientId () {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  return _.join(_.map(bytes, byte => _.padStart(byte.toString(16), 2, '0')), '')
}

// Register this client, eg a browser window, to the command clients service so that the client commands of its user
// target it once it is the target, see CommandClientsService. Options:
// - storage: where the client ID is kept, eg window.sessionStorage so that a window keeps its ID when reloaded, none by default
// - storageKey: key of the client ID in the storage, defaults to 'command-client-id'
// - target: whether the client becomes the target when registered for the first time, true by default
// - onTargetChanged(isTarget): called whenever this client becomes or is no longer the target
// The client has to be registered again whenever its connection is authenticated, eg on login or reconnection,
// keeping its target state. Returns { getId, isTarget, register, makeTarget, stop }.
export function createCommandClient (clientsService, options = {}) {
  const { storage, storageKey = 'command-client-id', onTargetChanged, logger = console } = options
  let clientId = (storage && storage.getItem(storageKey)) || generateClientId()
  let isTarget = false
  let wantsTarget = _.get(options, 'target', true)

  function setClientId (newClientId) {
    clientId = newClientId
    if (storage) storage.setItem(storageKey, clientId)
  }

  function updateTarget (targetState) {
    wantsTarget = targetState
    if (isTarget === targetState) return
    isTarget = targetState
    if (_.isFunction(onTargetChanged)) onTargetChanged(isTarget)
  }

  function onTarget (event) {
    updateTarget(event.id === clientId)
  }

  async function register () {
    try {
      const client = await clientsService.create({ id: clientId, target: wantsTarget })
      updateTarget(client.target)
    } catch (error) {
      // The ID is used by another client, eg a duplicated browser tab having the same session storage
      if (error.name === 'Conflict') {
        setClientId(generateClientId())
        return register()
      }
      logger.error('Cannot register command client', error)
    }
  }

  async function makeTarget () {
    const client = await clientsService.patch(clientId, { target: true })
    updateTarget(client.target)
  }

  setClientId(clientId)
  clientsService.on('target', onTarget)
  return {
    getId: () => clientId,
    isTarget: () => isTarget,
    register,
    makeTarget,
    stop: () => clientsService.removeListener('target', onTarget)
  }
}
