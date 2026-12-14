import _ from 'lodash'
import errors from '@feathersjs/errors'
import makeDebug from 'debug'
import { createCommandRegistry, isValidCommandName } from '../common/index.js'
import { createCommandsService } from './commands.service.js'

const debug = makeDebug('feathers-commands:openapi')

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete']
// Delay to wait for the response of an API, in milliseconds
const DEFAULT_TIMEOUT = 30000
// Effects of the commands according to the HTTP method of their operation, write by default
const HTTP_METHOD_EFFECTS = { get: 'read', delete: 'destructive' }

// Replace internal references, eg { $ref: '#/components/parameters/limit' }, by their value.
// Recursive references are kept as is as they cannot be inlined.
function resolveReferences (definition, value, references = []) {
  if (Array.isArray(value)) return _.map(value, item => resolveReferences(definition, item, references))
  if (!_.isPlainObject(value)) return value
  if (_.isString(value.$ref)) {
    if (_.includes(references, value.$ref)) return value
    const referencePath = _.split(_.replace(value.$ref, /^#\//, ''), '/')
    return resolveReferences(definition, _.get(definition, referencePath), _.concat(references, value.$ref))
  }
  return _.mapValues(value, item => resolveReferences(definition, item, references))
}

// Query parameters use the form style: arrays are repeated unless explode is false, eg bbox=1,2,3,4,
// and objects are exploded as name/value pairs, eg properties: { status: 'active' } => status=active
function appendQueryParameter (searchParams, parameter, value) {
  if (_.isNil(value)) return
  if (_.isPlainObject(value)) _.forOwn(value, (item, key) => searchParams.append(key, item))
  else if (Array.isArray(value) && (parameter.explode === false)) searchParams.append(parameter.name, _.join(value, ','))
  else _.forEach(_.castArray(value), item => searchParams.append(parameter.name, item))
}

// Message of an error response, eg { message } for Feathers services or { detail } for FastAPI services,
// the detail being a message, an object with a message or a list of validation errors with their location
function getErrorMessage (data, text) {
  const detail = _.get(data, 'detail')
  if (_.isString(detail)) return detail
  if (Array.isArray(detail)) return _.join(_.map(detail, error => _.join(_.compact([_.join(error.loc, '.'), error.msg]), ': ')), ', ')
  return _.get(data, 'message') || _.get(detail, 'message') || _.truncate(text, { length: 500 })
}

// Send a request to an API with the static query parameters and headers of the options, eg a service token,
// the access token of the caller being forwarded as bearer token unless disabled, eg when a service token is used.
// Options are { url, forwardToken, query, headers, timeout }, the URL being the base URL of the API.
// The request fails with a Timeout error if the API does not respond within the timeout, 30s by default, 0 to wait indefinitely.
export async function sendOpenApiRequest (options, { method = 'get', path, query = [], body }, accessToken) {
  const url = new URL(_.trimEnd(options.url, '/') + path)
  _.forOwn(options.query, (value, key) => url.searchParams.set(key, value))
  _.forEach(query, ({ parameter, value }) => appendQueryParameter(url.searchParams, parameter, value))
  const forwardToken = _.get(options, 'forwardToken', true)
  const headers = _.assign({ 'Content-Type': 'application/json' }, (forwardToken && accessToken) ? { Authorization: `Bearer ${accessToken}` } : {}, options.headers)
  debug(`${_.toUpper(method)} ${url.origin}${url.pathname}`)
  const timeout = _.get(options, 'timeout', DEFAULT_TIMEOUT)
  let response, text
  try {
    // The signal also applies to the reading of the response body
    response = await fetch(url, {
      method: _.toUpper(method),
      headers,
      body: _.isUndefined(body) ? undefined : JSON.stringify(body),
      signal: timeout ? AbortSignal.timeout(timeout) : undefined
    })
    text = await response.text()
  } catch (error) {
    // Query parameters are not part of the message as they might hold a service token
    if (_.get(error, 'name') === 'TimeoutError') throw new errors.Timeout(`No response from ${url.origin}${url.pathname} in ${timeout}ms`)
    throw error
  }
  let data = text
  try {
    data = JSON.parse(text)
  } catch (error) {
    // Not JSON
  }
  if (!response.ok) {
    // Map HTTP errors to Feathers errors, eg 404 => NotFound
    const ErrorType = _.get(errors.errors, response.status, errors.GeneralError)
    throw new ErrorType(getErrorMessage(data, text))
  }
  return data
}

// Command executing an operation of an API, its input being the parameters of the operation and its JSON body if any
function createOpenApiCommand (options, method, path, operation) {
  const name = isValidCommandName(operation.operationId) ? operation.operationId : _.camelCase(operation.operationId || `${method} ${path}`)
  const parameters = _.get(operation, 'parameters', [])
  const inputSchema = { type: 'object', properties: {}, required: [] }
  _.forEach(parameters, parameter => {
    inputSchema.properties[parameter.name] = _.assign({ description: parameter.description }, parameter.schema)
    if (parameter.required) inputSchema.required.push(parameter.name)
  })
  const bodySchema = _.get(operation, ['requestBody', 'content', 'application/json', 'schema'])
  if (bodySchema) {
    inputSchema.properties.body = _.assign({ description: operation.requestBody.description }, bodySchema)
    if (operation.requestBody.required) inputSchema.required.push('body')
  }
  return {
    name,
    description: _.join(_.compact([operation.summary, operation.description]), '. ') || `${_.toUpper(method)} ${path}`,
    effects: _.get(HTTP_METHOD_EFFECTS, method, 'write'),
    inputSchema: _.omitBy(inputSchema, _.isEmpty),
    async execute (input, { params }) {
      const operationPath = _.replace(path, /{([^}]+)}/g, (match, parameterName) => encodeURIComponent(input[parameterName]))
      const query = _.map(_.filter(parameters, { in: 'query' }), parameter => ({ parameter, value: input[parameter.name] }))
      return sendOpenApiRequest(options, { method, path: operationPath, query, body: input.body }, _.get(params, 'authentication.accessToken'))
    }
  }
}

// Commands of the operations of an OpenAPI definition, filtered by the lists of operation IDs to include and/or exclude
// given in options, eg { include: ['getFeatures', 'getFeature'] } or { exclude: ['deleteFeature'] }, all of them by default
export function createOpenApiCommands (definition, options = {}) {
  const paths = resolveReferences(definition, _.get(definition, 'paths', {}))
  const commands = _.flatMap(_.keys(paths), path => _.compact(_.map(HTTP_METHODS, method => {
    const operation = _.get(paths, [path, method])
    return operation ? createOpenApiCommand(options, method, path, operation) : null
  })))
  const includedCommands = options.include ? _.filter(commands, command => _.includes(options.include, command.name)) : commands
  return _.reject(includedCommands, command => _.includes(options.exclude, command.name))
}

// Registry of the commands of an OpenAPI definition
export function createOpenApiRegistry (definition, options = {}) {
  return createCommandRegistry(createOpenApiCommands(definition, options))
}

// Declare a commands service proxying the operations of an API described by an OpenAPI definition, eg
// registerOpenApiCommandsService(app, definition, { path: 'kfs/commands', url: 'https://api.kalisio.com/kfs', include: ['getFeatures'] })
// Options are the ones of sendOpenApiRequest() plus the path of the service and the operations to include and/or exclude.
export function registerOpenApiCommandsService (app, definition, options = {}) {
  const path = _.get(options, 'path', 'commands')
  const registry = createOpenApiRegistry(definition, options)
  debug(`Exposing ${registry.list().length} operations of ${options.url} on ${path}`)
  app.use(path, createCommandsService({ registry }), { methods: ['find', 'get', 'create'], events: [] })
  return app.service(path)
}
