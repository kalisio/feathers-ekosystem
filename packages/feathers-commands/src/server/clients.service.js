import _ from 'lodash'
import errors from '@feathersjs/errors'
import makeDebug from 'debug'
import { getUserChannelName, getClientChannelName } from './channels.js'

const { BadRequest, Conflict, NotAuthenticated, NotFound } = errors
const debug = makeDebug('feathers-commands:clients')

function getUserId (params) {
  const userId = _.get(params, 'user._id')
  if (!userId) throw new NotAuthenticated('A command client requires an authenticated user')
  return _.toString(userId)
}

// Clients of users executing client commands, eg the browser windows of an application, each one identified by an ID
// it generates. One client per user is the target of its client commands, eg the window driven by an AI agent:
// - create({ id, target }) registers the real-time connection of the calling client, which becomes the target
//   unless target is false, eg when registering again after a reconnection while another client is the target
// - patch(id, { target: true }) makes a client of the calling user the target
// - find() lists the clients of the calling user, get(id) returns one of them
// When the target disconnects or logs out the most recently registered or targeted client of the user becomes the target.
// A 'target' event { userId, id } is sent to the clients of the user whenever the target changes, id being null without target.
// Clients are kept in memory, the application must thus run a single server or route the connections of a user to the same server.
export class CommandClientsService {
  constructor () {
    // Clients indexed by ID: { id, userId, connection, usage }, usage ordering clients by their last registration or targeting
    this.clients = new Map()
    this.usageCount = 0
    // Client ID of the target indexed by user ID
    this.targets = new Map()
  }

  // Take care to not override properties set by frameworks, eg the path of KDK services
  setup (app) {
    this.app = app
    this.onConnectionClosed = (connection) => this.removeConnection(connection)
    this.onLogout = (authResult, params) => this.removeConnection(_.get(params, 'connection'))
    app.on('disconnect', this.onConnectionClosed)
    app.on('logout', this.onLogout)
  }

  serializeClient (client) {
    return { id: client.id, userId: client.userId, target: this.targets.get(client.userId) === client.id }
  }

  getUserClient (id, params) {
    const client = this.clients.get(id)
    // A user can only access its own clients
    if (!client || client.userId !== getUserId(params)) throw new NotFound(`No client ${id}`)
    return client
  }

  // Target client of a user if any, used by the commands service to send client commands
  getTarget (userId) {
    const targetId = this.targets.get(_.toString(userId))
    return targetId ? this.serializeClient(this.clients.get(targetId)) : null
  }

  setTarget (userId, client) {
    const previousTargetId = this.targets.get(userId)
    if (client) {
      client.usage = this.useClient()
      this.targets.set(userId, client.id)
    } else {
      this.targets.delete(userId)
    }
    const targetId = client ? client.id : null
    if (previousTargetId === targetId) return
    debug(`Target of user ${userId} is now ${targetId}`)
    this.emit('target', { userId, id: targetId })
  }

  useClient () {
    this.usageCount += 1
    return this.usageCount
  }

  async find (params = {}) {
    const userId = getUserId(params)
    return _.map(_.filter(Array.from(this.clients.values()), { userId }), client => this.serializeClient(client))
  }

  async get (id, params = {}) {
    return this.serializeClient(this.getUserClient(id, params))
  }

  async create (data = {}, params = {}) {
    const userId = getUserId(params)
    const { connection } = params
    if (!connection) throw new BadRequest('A command client requires a real-time connection')
    if (!_.isString(data.id) || _.isEmpty(data.id)) throw new BadRequest('A command client requires an ID')
    const existingClient = this.clients.get(data.id)
    // The ID might be used by another client, eg a duplicated browser tab, which has to generate a new one
    if (existingClient && (existingClient.userId !== userId || existingClient.connection !== connection)) {
      throw new Conflict(`Client ${data.id} is already registered`)
    }
    const client = { id: data.id, userId, connection, usage: this.useClient() }
    this.clients.set(client.id, client)
    this.app.channel(getClientChannelName(client.id)).join(connection)
    debug(`Client ${client.id} registered for user ${userId}`)
    if (_.get(data, 'target', true) || !this.targets.has(userId)) this.setTarget(userId, client)
    return this.serializeClient(client)
  }

  async patch (id, data = {}, params = {}) {
    const client = this.getUserClient(id, params)
    if (data.target !== true) throw new BadRequest('A command client can only be made the target')
    this.setTarget(client.userId, client)
    return this.serializeClient(client)
  }

  removeConnection (connection) {
    if (!connection) return
    _.forEach(_.filter(Array.from(this.clients.values()), { connection }), client => {
      this.clients.delete(client.id)
      this.app.channel(getClientChannelName(client.id)).leave(connection)
      debug(`Client ${client.id} of user ${client.userId} removed`)
      if (this.targets.get(client.userId) !== client.id) return
      // Fall back to the most recently used client of the user
      const nextTarget = _.maxBy(_.filter(Array.from(this.clients.values()), { userId: client.userId }), 'usage')
      this.setTarget(client.userId, nextTarget)
    })
  }

  async teardown () {
    if (!this.app) return
    this.app.removeListener('disconnect', this.onConnectionClosed)
    this.app.removeListener('logout', this.onLogout)
  }
}

export function createCommandClientsService (options) {
  return new CommandClientsService(options)
}

// Events of the service only reach the connected clients of the user
export function publishCommandClientsService (app, service) {
  // Channels are only available with a real-time transport
  if (!_.isFunction(service.publish)) return
  service.publish('target', (event) => app.channel(getUserChannelName(event.userId)))
  service.publish((data, context) => {
    const userId = _.get(context, 'params.user._id')
    return userId ? app.channel(getUserChannelName(userId)) : null
  })
}

// Declare the command clients service, eg POST /command-clients { id }.
// It must not be distributed as it manages the real-time connections of the application.
export function registerCommandClientsService (app, options = {}) {
  const path = _.get(options, 'path', 'command-clients')
  app.use(path, createCommandClientsService(options), {
    methods: ['find', 'get', 'create', 'patch'],
    events: ['target']
  })
  const service = app.service(path)
  publishCommandClientsService(app, service)
  return service
}
