import _ from 'lodash'
import { isValidCommandName } from './descriptor.js'

const MAX_TOOL_NAME_LENGTH = 64
const PROVIDER_KEY_REGEXP = /^[a-zA-Z0-9_-]+$/
const PROVIDER_SEPARATOR = '_'

// MCP tool names only allow [a-zA-Z0-9_-] and are limited in length, eg ('kano', 'showLayer') => 'kano_showLayer'.
// The name can be decoded back with fromToolName() so that a tool call can be routed without knowing the commands.
export function toToolName (providerKey, commandName) {
  if (!PROVIDER_KEY_REGEXP.test(_.toString(providerKey))) throw new Error(`Invalid provider key ${providerKey}`)
  if (!isValidCommandName(commandName)) throw new Error(`Invalid command name ${commandName}`)
  const toolName = providerKey + PROVIDER_SEPARATOR + commandName
  if (toolName.length > MAX_TOOL_NAME_LENGTH) throw new Error(`Tool name ${toolName} exceeds ${MAX_TOOL_NAME_LENGTH} characters`)
  return toolName
}

// Decode a tool name given the known provider keys, the longest matching key wins,
// eg ('kano_showLayer', ['kano']) => { providerKey: 'kano', commandName: 'showLayer' }, null if it does not match
export function fromToolName (toolName, providerKeys) {
  const providerKey = _.last(_.sortBy(_.filter(providerKeys, key => _.startsWith(toolName, key + PROVIDER_SEPARATOR)), 'length'))
  if (!providerKey) return null
  const commandName = toolName.slice(providerKey.length + PROVIDER_SEPARATOR.length)
  return isValidCommandName(commandName) ? { providerKey, commandName } : null
}

export function toToolAnnotations (descriptor) {
  return {
    readOnlyHint: descriptor.effects === 'read',
    destructiveHint: descriptor.effects === 'destructive',
    openWorldHint: false
  }
}

// MCP tool definition of a command, as listed by tools/list
export function toToolDefinition (providerKey, descriptor) {
  return _.assign({ name: toToolName(providerKey, descriptor.name) },
    _.pick(descriptor, ['description', 'inputSchema', 'outputSchema']),
    { annotations: toToolAnnotations(descriptor) })
}
