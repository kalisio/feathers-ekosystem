import { feathers } from '@feathersjs/feathers'
import { MemoryService } from '@feathersjs/memory'
import { Authorization } from '@kalisio/common-authorization'
import { is } from '@kalisio/common-core/predicates'
import { AuthorizationService, resolveAuthorization } from '../src/index.js'

export const ALIASES = {
  update: ['patch'],
  read: ['get', 'find'],
  all: ['read', 'create', 'update', 'remove']
}

// The permission filters rely on these operators, which services must allow
export const OPERATORS = ['$and', '$nor', '$elemMatch', '$exists']

export const actorKey = actor => is.nil(actor) ? ['anonymous'] : ['actor', actor._id]

// An engine with linear roles and per-resource permissions stored in an authorizations scope
export function createAuthorization ({ cache = true } = {}) {
  const authorization = new Authorization({
    aliases: ALIASES,
    ...(cache ? { cache: { key: actorKey } } : {})
  })
  authorization.roles.register('member', {})
  authorization.roles.register('manager', { inherits: ['member'] })
  authorization.roles.register('owner', { inherits: ['manager'] })
  authorization.registerHook('users', (actor, { can }) => {
    can('service', 'users')
    if (is.nil(actor)) return
    can('service', ['authorizations', 'messages'])
    can('read', 'users')
    can('update', 'users', { _id: actor._id })
  })
  // Asynchronous, as an application hook loading data would be
  authorization.registerHook('resources', async (actor, { defineRoleAbilities }) => {
    for (const entry of actor?.authorizations ?? []) {
      await defineRoleAbilities(entry.permissions, {
        member: ({ can }) => can('read', 'messages', { _id: entry._id }),
        // Escalation is prevented by the rules: a manager grants up to the manager role
        manager: ({ can }) => {
          can('update', 'messages', { _id: entry._id })
          can(['create', 'remove'], 'authorizations', { resource: entry._id, permissions: { $in: ['member', 'manager'] } })
        },
        owner: ({ can }) => {
          can('remove', 'messages', { _id: entry._id })
          can(['create', 'remove'], 'authorizations', { resource: entry._id })
        }
      })
    }
  })
  return authorization
}

// The application positions the hooks, resolveAuthorization by default
export async function createApp ({ authorization = createAuthorization(), paginate, hooks = { before: { all: [resolveAuthorization()] } }, serviceOptions = {} } = {}) {
  const app = feathers()
  app.hooks(hooks)
  app.use('users', new MemoryService({ id: '_id', multi: true, operators: OPERATORS }))
  app.use('messages', new MemoryService({ id: '_id', multi: true, operators: OPERATORS, paginate }))
  app.use('authorizations', new AuthorizationService({ authorization, scopes: ['authorizations'], ...serviceOptions }))
  // Services are set up with the application, as on listen
  await app.setup()
  return { app, authorization }
}

export async function createData (app) {
  await app.service('messages').create([
    { _id: 'm1', title: 'First' },
    { _id: 'm2', title: 'Second' },
    { _id: 'm3', title: 'Third' }
  ])
  await app.service('users').create([
    { _id: 'owner', authorizations: [entry('owner', 'm1')] },
    { _id: 'manager', authorizations: [entry('manager', 'm1'), entry('member', 'm2')] },
    { _id: 'member', authorizations: [entry('member', 'm1')] },
    { _id: 'other' }
  ])
}

// Params of a call coming from a transport
export const external = (user, params = {}) => ({ provider: 'rest', user, ...params })

export const entry = (permissions, resource) => ({ _id: resource, permissions })
