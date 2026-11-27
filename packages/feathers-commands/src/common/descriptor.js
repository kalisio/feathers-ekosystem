import _ from 'lodash'

// Effects of a command, from the safest to the most dangerous
export const COMMAND_EFFECTS = ['read', 'write', 'destructive']
// Where a command is executed, server side or in the browser of the user
export const COMMAND_TARGETS = ['server', 'client']

// Names are made of letters, digits and underscores so that they can be used as tool names, eg 'showLayer'
const COMMAND_NAME_REGEXP = /^[a-z][a-z0-9_]*$/i

export function isValidCommandName (name) {
  return _.isString(name) && COMMAND_NAME_REGEXP.test(name)
}

// Check and normalise a command descriptor, the only mandatory function being execute for server commands
// - name: unique name, letters, digits and underscores only
// - description: used by agents to select the command
// - effects: read, write or destructive
// - inputSchema: JSON schema of the input object
// - target: server (default) or client
// - execute(input, context): only for server commands
export function defineCommand (descriptor) {
  if (!_.isPlainObject(descriptor)) throw new Error('A command descriptor must be an object')
  const { name, description, effects = 'write', target = 'server', inputSchema, execute } = descriptor
  if (!isValidCommandName(name)) throw new Error(`Invalid command name ${name}`)
  if (!_.isString(description) || _.isEmpty(description)) throw new Error(`Command ${name} requires a description`)
  if (!_.includes(COMMAND_EFFECTS, effects)) throw new Error(`Command ${name} has invalid effects ${effects}`)
  if (!_.includes(COMMAND_TARGETS, target)) throw new Error(`Command ${name} has invalid target ${target}`)
  if (!_.isUndefined(execute) && !_.isFunction(execute)) throw new Error(`Command ${name} execute must be a function`)
  const normalizedInputSchema = _.defaultTo(inputSchema, { type: 'object', properties: {} })
  if (_.get(normalizedInputSchema, 'type') !== 'object') throw new Error(`Command ${name} input schema must describe an object`)
  return Object.freeze(_.assign({}, descriptor, { effects, target, inputSchema: normalizedInputSchema }))
}

// Data-only view of a descriptor, eg to be listed or sent to a remote app or a client
export function serializeCommand (descriptor) {
  return _.omitBy(descriptor, _.isFunction)
}
