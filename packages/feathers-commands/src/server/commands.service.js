import _ from 'lodash'
import { randomUUID } from 'node:crypto'
import errors from '@feathersjs/errors'
import makeDebug from 'debug'
import { serializeCommand, validateCommandInput } from '../common/index.js'
import { getUserChannelName, getClientChannelName } from './channels.js'

const { BadRequest, GeneralError, NotAuthenticated, NotFound, NotImplemented, Timeout, Unavailable } = errors
const debug = makeDebug('feathers-commands:service')

const DEFAULT_TIMEOUT = 30000

function getUserId (params) {
  const userId = _.get(params, 'user._id')
  if (!userId) throw new NotAuthenticated('A client command requires an authenticated user')
  return _.toString(userId)
}

// Service exposing the commands of a registry
// - find() lists the commands available
// - get(name) returns a command, or get(id) a pending client command of the calling user,
//   eg so that generic authorisation hooks can fetch it before a patch
// - create({ name, arguments }) validates the input then executes a command and resolves with { name, result }:
//   server commands are executed by their descriptor, client commands are sent with a 'command' event
//   to the target client of the user when the clients option is set (see CommandClientsService), eg the browser window
//   driven by an AI agent, otherwise to the connected clients of the user, the first outcome sent back being the result
// - patch(id, { result } | { error }) is used by a client to send back the outcome of a client command
// Permissions are left to the application, eg with hooks on the commands service checking its own abilities.
// The service can be distributed (eg with feathers-distributed) so that remote apps such as the MCP hub use it.
export class CommandsService {
  constructor (options = {}) {
    if (!options.registry) throw new Error('The commands service requires a registry')
    this.registry = options.registry
    this.timeout = _.get(options, 'timeout', DEFAULT_TIMEOUT)
    // Clients of users with their target, eg the command clients service, otherwise commands go to all the clients of a user
    this.clients = options.clients
    // Client commands waiting for an outcome, indexed by ID
    this.pendingCommands = new Map()
  }

  // Take care to not override properties set by frameworks, eg the path of KDK services
  setup (app) {
    this.app = app
  }

  getCommand (name) {
    const descriptor = this.registry.get(name)
    if (!descriptor) throw new NotFound(`Command ${name} does not exist`)
    return descriptor
  }

  async find (params = {}) {
    // Commands can be filtered by effects and target, eg ?effects=read
    const filter = _.pickBy(_.pick(params.query, ['effects', 'target']))
    return _.map(this.registry.list(filter), serializeCommand)
  }

  async get (id, params = {}) {
    const pendingCommand = this.pendingCommands.get(id)
    if (pendingCommand) {
      // A user can only access its own commands
      if (pendingCommand.userId !== getUserId(params)) throw new NotFound(`No pending command ${id}`)
      return _.pick(pendingCommand, ['id', 'userId', 'name'])
    }
    return serializeCommand(this.getCommand(id))
  }

  async create (data = {}, params = {}) {
    const descriptor = this.getCommand(data.name)
    const input = _.assign({}, data.arguments)
    const validationErrors = validateCommandInput(descriptor, input)
    if (!_.isEmpty(validationErrors)) throw new BadRequest(`Invalid input for command ${descriptor.name}: ${_.join(validationErrors, ', ')}`, { errors: validationErrors })
    if (descriptor.target === 'client') return { name: descriptor.name, result: await this.sendToClient(descriptor, input, params) }
    if (!_.isFunction(descriptor.execute)) throw new NotImplemented(`Command ${descriptor.name} has no executor`)
    debug('Executing command', descriptor.name, input)
    const result = await descriptor.execute(input, { app: this.app, params, descriptor })
    return { name: descriptor.name, result }
  }

  // Send a command to the target client of the user, or to all its connected clients, then wait for the first outcome
  sendToClient (descriptor, input, params) {
    const command = { id: randomUUID(), userId: getUserId(params), name: descriptor.name, arguments: input }
    if (this.clients) {
      const target = this.clients.getTarget(command.userId)
      // Fail immediately instead of waiting for the timeout
      if (!target) return Promise.reject(new Unavailable(`No client of the user is connected to run command ${command.name}`))
      command.clientId = target.id
    }
    const outcome = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(command.id)
        reject(new Timeout(`No client answered command ${command.name} in ${this.timeout}ms`))
      }, this.timeout)
      this.pendingCommands.set(command.id, { resolve, reject, timer, id: command.id, userId: command.userId, name: command.name })
    })
    debug('Sending client command', command)
    this.emit('command', command)
    return outcome
  }

  async patch (id, data = {}, params = {}) {
    const userId = getUserId(params)
    const pendingCommand = this.pendingCommands.get(id)
    // A user can only answer its own commands
    if (!pendingCommand || pendingCommand.userId !== userId) throw new NotFound(`No pending command ${id}`)
    clearTimeout(pendingCommand.timer)
    this.pendingCommands.delete(id)
    debug('Receiving client command outcome', id)
    if (data.error) pendingCommand.reject(new GeneralError(data.error))
    else pendingCommand.resolve(data.result)
    return { id }
  }

  async teardown () {
    this.pendingCommands.forEach(pendingCommand => clearTimeout(pendingCommand.timer))
    this.pendingCommands.clear()
  }
}

export function createCommandsService (options) {
  return new CommandsService(options)
}

// Events of the service only reach the connected clients of the user, whatever the app publishers:
// commands go to their target client if any otherwise to their target user, other events (eg created with the result) to the calling user if any.
// The service publishers take precedence over app ones, eg broadcasting to all authenticated users.
export function publishCommandsService (app, service) {
  // Channels are only available with a real-time transport
  if (!_.isFunction(service.publish)) return
  service.publish('command', (command) => app.channel(command.clientId ? getClientChannelName(command.clientId) : getUserChannelName(command.userId)))
  service.publish((data, context) => {
    const userId = _.get(context, 'params.user._id')
    return userId ? app.channel(getUserChannelName(userId)) : null
  })
}

// Declare the commands service, eg POST /commands { name, arguments }.
// When distributed (eg with feathers-distributed) its events are not, as they only target the clients of users.
export function registerCommandsService (app, options = {}) {
  const path = _.get(options, 'path', 'commands')
  app.use(path, createCommandsService(options), {
    methods: ['find', 'get', 'create', 'patch'],
    events: ['command'],
    distributedEvents: []
  })
  const service = app.service(path)
  publishCommandsService(app, service)
  return service
}
