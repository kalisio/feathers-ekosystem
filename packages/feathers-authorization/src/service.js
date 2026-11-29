import { Authorization } from '@kalisio/common-authorization'
import { assert, conform, ensure, has, is, match, optional } from '@kalisio/common-core/predicates'
import { getLogger } from '@kalisio/common-core/runtime'
import { sameId } from './ids.js'
import { getAuthorizationRequest } from './request.js'

const logger = getLogger('feathers-authorization').getChild('service')

// A plain identifier, so that a scope can target neither a nested field nor a database operator
const SCOPE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/
// safePropertyName also rejects names with a special meaning on objects, such as __proto__ or toString
const isScopeName = value => is.safePropertyName(value) && match.pattern(value, SCOPE_NAME_PATTERN)

const OPTIONS_SCHEMA = {
  authorization: value => is.instanceOf(value, Authorization),
  // Properties of the subjects holding their permissions, the only ones this service writes
  scopes: value => is.nonEmptyArrayOf(value, isScopeName) && new Set(value).size === value.length,
  // Context of the resources of a service, stored with the permissions granted on them
  getContext: optional(is.function)
}

// A scope which is not an array is inconsistent data, never taken for an empty one
function getEntries (subject, scope) {
  const entries = subject[scope]
  ensure.that(entries, optional(is.array), `${scope} must be an array`)
  return entries ?? []
}

// getContext is the only source of the stored context: one held by the resource or a previous entry is replaced
function toEntry (base, permissions, context) {
  const { context: previous, ...entry } = base
  return is.defined(context) ? { ...entry, permissions, context } : { ...entry, permissions }
}

// The request resolved for this call by the resolveAuthorization hook, then authorized by the authorize hook for an
// external call, both hooks being registered by the application
function getRequest (params, method) {
  const request = getAuthorizationRequest(params)
  ensure.that(request, value => value?.method === method, 'no authorization request resolved: the resolveAuthorization hook must run before the authorization service')
  // Same convention as Feathers: transports set the provider, internal calls do not
  if (has.key(params, 'provider')) {
    ensure.that(request.authorized, is.booleanTrue, 'external authorization request not authorized: the authorize hook must run after the resolveAuthorization hook')
  }
  return request
}

async function grant (authorizationService, subject, { scope, permissions, context, resource, subjectsService }, params) {
  const entries = [...getEntries(subject, scope)]
  const index = entries.findIndex(entry => sameId(entry?._id, resource._id))
  // The resource is copied in the scope on the first grant
  if (index === -1) entries.push(toEntry(resource, permissions, context))
  else entries[index] = toEntry(entries[index], permissions, context)
  const patched = await subjectsService.patch(subject._id, { [scope]: entries }, { user: params.user })
  authorizationService.authorization.invalidateAbility(patched)
  logger.debug(`${permissions} granted to ${subject._id} on ${resource._id} in scope ${scope}`)
  return patched
}

async function revoke (authorizationService, subject, { scope, resource, subjectsService }, params) {
  const entries = getEntries(subject, scope)
  const remaining = entries.filter(entry => !sameId(entry?._id, resource._id))
  if (remaining.length === entries.length) return subject
  const patched = await subjectsService.patch(subject._id, { [scope]: remaining }, { user: params.user })
  authorizationService.authorization.invalidateAbility(patched)
  logger.debug(`permissions of ${subject._id} on ${resource._id} removed in scope ${scope}`)
  return patched
}

// Stores the permissions of subjects on resources, in a scope of each subject, e.g. users.organizations.
// Abilities are computed from them by the hooks registered on the authorization engine.
// Its methods only execute requests resolved by the resolveAuthorization hook, which the application registers
export class AuthorizationService {
  constructor (options = {}) {
    assert.that(
      options,
      value => is.plainObject(value) && conform.schema(value, OPTIONS_SCHEMA) &&
        Object.keys(value).every(key => Object.hasOwn(OPTIONS_SCHEMA, key)),
      'invalid authorization service options'
    )
    this.authorization = options.authorization
    // A copy, so that changing the array given in options has no effect; the set itself remains mutable
    this.scopes = new Set(options.scopes)
    this.getContext = options.getContext ?? (() => undefined)
  }

  setup (app, path) {
    this.app = app
    this.path = path
    // Parent of the mount point: <context>/members designates api/<context>/members from api/authorizations
    this.basePath = path.split('/').slice(0, -1).join('/')
  }

  // Grants permissions to subjects on a resource, as resolved by the resolveAuthorization hook
  async create (data, params = {}) {
    const request = getRequest(params, 'create')
    return Promise.all(request.subjects.map(subject => grant(this, subject, request, params)))
  }

  // Removes the permissions of subjects on a resource, as resolved by the resolveAuthorization hook
  async remove (id, params = {}) {
    const request = getRequest(params, 'remove')
    return Promise.all(request.subjects.map(subject => revoke(this, subject, request, params)))
  }
}
