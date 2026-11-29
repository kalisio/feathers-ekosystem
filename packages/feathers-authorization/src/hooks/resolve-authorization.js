import errors from '@feathersjs/errors'
import { ensure, has, is, optional } from '@kalisio/common-core/predicates'
import { getLogger } from '@kalisio/common-core/runtime'
import { AuthorizationService } from '../service.js'
import { setAuthorizationRequest } from '../request.js'
import { isId, toIdString } from '../ids.js'

const { BadRequest, Forbidden } = errors
const logger = getLogger('feathers-authorization').getChild('hooks')

const METHODS = ['create', 'remove']
// Objects and services the server may give in params, consumed by the hook
const TRUSTED_PARAMS = ['subjects', 'resource', 'subjectsService', 'resourcesService']

// A JSON payload cannot hold functions: a value providing get is a service given by the server
const isService = value => is.function(value?.get)
// Same convention as Feathers: transports set the provider, internal calls do not
const isExternal = params => has.key(params, 'provider')

// A name designates a service relative to the mount point of the authorization service
function resolveService (authorizationService, value, field) {
  if (isService(value)) return value
  // Without leading, trailing or empty segments, nor . or .. ones: always below the parent of the mount point
  ensure.that(value, is.safeRelativePath, `${field} must be a relative service path`, BadRequest)
  const { app, basePath } = authorizationService
  const path = is.emptyString(basePath) ? value : `${basePath}/${value}`
  let service
  try {
    service = app.service(path)
  } catch (error) {
    // Feathers throws on an unknown path
    logger.debug(`cannot resolve ${field} ${path}: ${error.message}`)
  }
  ensure.that(service, isService, `${field} ${value} cannot be found`, BadRequest)
  return service
}

// Path relative to the mount point of the authorization service, the way a request designates the service,
// whether it was designated by name or given as an instance: Feathers registers services by path in app.services
function getServicePath (authorizationService, service) {
  const { app, basePath } = authorizationService
  const path = Object.keys(app.services).find(key => app.services[key] === service)
  if (is.nil(path) || is.emptyString(basePath)) return path
  // A service outside of the parent of the mount point cannot be designated
  return path.startsWith(`${basePath}/`) ? path.slice(basePath.length + 1) : undefined
}

// An external caller cannot tell a missing resource or subject from one it may not designate
async function get (service, id, params) {
  try {
    return await service.get(id, { user: params.user })
  } catch (error) {
    if (error.code === 404 && isExternal(params)) throw new Forbidden('You are not allowed to change these authorizations')
    throw error
  }
}

async function getResource (service, id, params) {
  ensure.that(id, isId, 'resource must be an id', BadRequest)
  return get(service, id, params)
}

async function getSubjects (service, ids, params) {
  if (is.nil(ids)) {
    // Every subject, e.g. to clean up the permissions on a removed resource: reserved to the server
    ensure.that(isExternal(params), is.booleanFalse, 'subjects must be given', BadRequest)
    const result = await service.find({ query: {}, paginate: false, user: params.user })
    return is.array(result) ? result : result.data
  }
  const list = is.array(ids) ? ids : [ids]
  ensure.that(list, value => is.nonEmptyArrayOf(value, isId), 'subjects must be ids', BadRequest)
  // Each subject is fetched, then written, once
  const unique = new Map(list.map(id => [toIdString(id), id]))
  return Promise.all([...unique.values()].map(id => get(service, id, params)))
}

// Validates and resolves the request of a create or remove call on an authorization service, so that the
// application hooks and the service method rely on the same subjects, resource and services. A no-op on any
// other call, so that it can be registered for all services. The application positions it: after authentication,
// before authorization and before the hooks relying on the request.
// Objects and services given by the server in params are used as is, a request designating them by id or name,
// then removed from the params.
export function resolveAuthorization () {
  return async function resolveAuthorizationHook (context) {
    const { service, method, params } = context
    if (!is.instanceOf(service, AuthorizationService) || !METHODS.includes(method)) return context
    // Not an assertion: the service would refuse the call anyway, but the cause would be less obvious
    ensure.that(context.type, type => type === 'before', 'resolveAuthorization must be used as a before hook', Error)
    const isCreate = method === 'create'
    // create reads its data, falling back on the query; remove reads the query, the resource being the id
    const input = isCreate ? { ...params.query, ...context.data } : { ...params.query, resource: context.id }
    ensure.that(input.scope, scope => service.scopes.has(scope), 'scope must be one of the scopes of the service', BadRequest)
    if (isCreate) {
      // Whoever grants them, permissions must be a registered role
      const { roles } = service.authorization
      ensure.that(input.permissions, value => is.nonEmptyString(value) && roles.has(value), 'permissions must be a registered role', BadRequest)
    }
    const subjectsService = resolveService(service, params.subjectsService ?? input.subjectsService, 'subjectsService')
    const resourcesService = resolveService(service, params.resourcesService ?? input.resourcesService, 'resourcesService')
    const resource = params.resource ?? await getResource(resourcesService, input.resource, params)
    const subjects = params.subjects ?? await getSubjects(subjectsService, input.subjects, params)
    ensure.that(resource?._id, isId, 'resource must have a valid _id')
    ensure.that(subjects, value => is.arrayOf(value, subject => isId(subject?._id)), 'subjects must be documents with a valid _id')
    const request = {
      method,
      scope: input.scope,
      subjectsService,
      resourcesService,
      // For the rules, the same however the services are given
      subjectsServicePath: getServicePath(service, subjectsService),
      resourcesServicePath: getServicePath(service, resourcesService),
      resource,
      subjects
    }
    if (isCreate) {
      request.permissions = input.permissions
      request.context = service.getContext(resourcesService)
      // Written to the database: any other type would make the stored contexts inconsistent
      ensure.that(request.context, optional(is.nonEmptyString), 'getContext must return a non-empty string or undefined')
    }
    // Consumed: service instances in params break serialization, e.g. by feathers-sync
    for (const key of TRUSTED_PARAMS) delete params[key]
    setAuthorizationRequest(params, request)
    return context
  }
}
