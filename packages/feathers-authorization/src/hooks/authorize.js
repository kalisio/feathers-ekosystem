import errors from '@feathersjs/errors'
import { permissions } from '@kalisio/common-authorization'
import { assert, conform, ensure, has, is, optional } from '@kalisio/common-core/predicates'
import { getLogger } from '@kalisio/common-core/runtime'
import { cast } from '@kalisio/common-core/utilities'
import { AuthorizationService } from '../service.js'
import { getAuthorizationRequest } from '../request.js'
import { sameId } from '../ids.js'

const { BadRequest, Forbidden, MethodNotAllowed } = errors
const logger = getLogger('feathers-authorization').getChild('hooks')

const STANDARD_METHODS = new Set(['find', 'get', 'create', 'update', 'patch', 'remove'])
const AUTHORIZATION_METHODS = ['create', 'remove']

const AUTHORIZE_OPTIONS_SCHEMA = {
  // Path of the authorization service holding the engine
  service: optional(is.nonEmptyString),
  // What a call targets, or nil when it is not subject to authorization
  target: optional(is.function),
  // Actor of a call, the authenticated user by default
  getActor: optional(is.function)
}

const TARGET_SCHEMA = {
  // Checked against the service rules, access being granted by any of several paths
  path: value => is.nonEmptyString(value) || is.nonEmptyArrayOf(value, is.nonEmptyString),
  // Checked against the item rules
  subjectType: is.nonEmptyString,
  // Properties not stored on the items, such as a context, taking part in the conditions
  attributes: optional(is.plainObject)
}

// By default a service is protected under its path, which is also the subject type of its items
const defaultTarget = context => ({ path: context.path, subjectType: context.path })
const defaultGetActor = context => context.params.user

const forbidden = (method, subjectType) =>
  new Forbidden(`You are not allowed to perform ${method} operation on ${subjectType}`)

// A plain top-level property: dotted keys and operators would need the semantics of the database
// to evaluate the item as written
const isPlainKey = key => is.safePropertyName(key) && !key.startsWith('$') && !key.includes('.')

// Allowed whatever the item, for the method and each field: the only access provable without the item.
// Evaluating the rules on an empty object would not do, as conditions such as { $exists: false } match it
function isUnconditional (ability, method, subjectType, attributes, fields = []) {
  return [undefined, ...fields].every(field =>
    is.emptyObject(permissions.toMongoQuery(ability, method, subjectType, { field, attributes })))
}

// Allowed on this item, for the method and each field. With nested fields, CASL only grants a top-level
// field to a rule on it or on all its subfields (profile, profile.*), not to a rule on some of them (profile.name)
function isAllowedOn (ability, method, subjectType, item, attributes, fields = []) {
  return [undefined, ...fields].every(field =>
    permissions.can(ability, method, subjectType, { ...item }, { field, attributes }))
}

// Fields written by patch or update data, its id excepted, which can only be the one of the item:
// given with several items, none can be
function getWrittenFields (data, idField, id) {
  ensure.that(
    data,
    value => is.plainObject(value) && Object.keys(value).every(isPlainKey),
    'data with dotted keys or operators cannot be authorized',
    BadRequest
  )
  ensure.that(
    data,
    value => !Object.hasOwn(value, idField) || (is.defined(id) && sameId(value[idField], id)),
    'the id of an item cannot be modified',
    BadRequest
  )
  return Object.keys(data).filter(key => key !== idField)
}

const getIdField = service => service.id ?? '_id'

function mustCheck (params) {
  // Internal calls are trusted
  let check = has.key(params, 'provider')
  // An explicit request overrides the defaults for this call only, as in the KDK: consumed, it does not apply
  // to the calls made with the same params, such as the internal get of checkWithId or a forwarding hook
  if (has.key(params, 'checkAuthorization')) {
    check = params.checkAuthorization === true
    delete params.checkAuthorization
  }
  return check
}

function hasServiceAccess (ability, path) {
  return [path].flat().some(candidate => permissions.can(ability, 'service', candidate))
}

// Same shape as the page of a Feathers adapter, the limit being computed as getLimit does in adapter-commons
function emptyResult ({ params, service }) {
  const paginate = params.paginate !== undefined ? params.paginate : service.options?.paginate
  if (!paginate?.default) return []
  const query = params.query ?? {}
  const limit = cast.integer(query.$limit, -1)
  return {
    total: 0,
    limit: Math.min(limit >= 0 ? limit : paginate.default, is.number(paginate.max) ? paginate.max : Infinity),
    skip: cast.integer(query.$skip, 0),
    data: []
  }
}

function checkWithoutId (context, ability, { subjectType, attributes }) {
  const { method, params, data, service } = context
  // Custom methods are checked as create, against the data they receive
  if (method === 'create' || !STANDARD_METHODS.has(method)) {
    const items = is.array(data) ? data : [data]
    const allowed = items.every(item => {
      if (!is.object(item) || is.array(item)) {
        return isUnconditional(ability, method, subjectType, attributes)
      }
      const fields = method === 'create'
        ? Object.keys(item).filter(key => key !== getIdField(service))
        : []
      return isAllowedOn(ability, method, subjectType, item, attributes, fields)
    })
    if (!allowed) throw forbidden(method, subjectType)
  }
  // Patching several items cannot be checked as written without fetching them: only an unconditional access is
  if (method === 'patch') {
    if (!isUnconditional(ability, method, subjectType, attributes, getWrittenFields(data, getIdField(service), null))) {
      throw new MethodNotAllowed(`Patching several items of ${subjectType} is only allowed whatever the items`)
    }
    return
  }
  // Only the items the actor is allowed to reach are queried
  const filter = permissions.toMongoQuery(ability, method, subjectType, { attributes })
  if (is.nil(filter)) {
    if (method !== 'find') throw forbidden(method, subjectType)
    // Access to the service but to none of its items
    context.result = emptyResult(context)
    return
  }
  if (is.nonEmptyObject(filter)) {
    const query = params.query ?? {}
    // Combine conditions through $and to prevent client conditions from overriding permissions
    const conjuncts = is.nil(query.$and) ? [] : [query.$and].flat()
    params.query = { ...query, $and: [...conjuncts, filter] }
  }
}

// Calls whose request is resolved by the resolveAuthorization hook
const isAuthorizationCall = ({ service, method }) =>
  is.instanceOf(service, AuthorizationService) && AUTHORIZATION_METHODS.includes(method)

// Role of a subject on a resource, in a scope
function getRole (subject, scope, resourceId) {
  const entries = subject[scope]
  return is.array(entries) ? entries.find(entry => sameId(entry?._id, resourceId))?.permissions : undefined
}

// Checks what the authorization service will actually process, as the KDK rules describe it: the services
// as designated, the resource and the scope, then each subject with the role granted or the one removed
function checkRequest (context, ability, { subjectType, attributes }) {
  const { method, params } = context
  const request = getAuthorizationRequest(params)
  const { scope, resource, subjectsServicePath, resourcesServicePath } = request
  // The rules could not tell such services from others
  if (is.nil(subjectsServicePath) || is.nil(resourcesServicePath)) throw forbidden(method, subjectType)
  for (const subject of request.subjects) {
    const item = {
      scope,
      subjectsService: subjectsServicePath,
      resourcesService: resourcesServicePath,
      resource: resource._id,
      subjects: subject._id,
      permissions: method === 'create' ? request.permissions : getRole(subject, scope, resource._id)
    }
    if (!permissions.can(ability, method, subjectType, item, { attributes })) throw forbidden(method, subjectType)
  }
}

// Lets the authorization service execute the request of an external call. Like params.authorised in the KDK, it
// records that authorize ran and let the call through: after evaluating the rules, or by a decision of the server,
// i.e. params.checkAuthorization set to false or a nil target, which external input cannot produce
function markAuthorized (context) {
  const request = getAuthorizationRequest(context.params)
  if (isAuthorizationCall(context) && request?.method === context.method) request.authorized = true
}

async function checkWithId (context, ability, { subjectType, attributes }) {
  const { method, service, params, id, data } = context
  const idField = getIdField(service)
  const writes = method === 'patch' || method === 'update'
  const fields = writes ? getWrittenFields(data, idField, id) : []
  // Fetched as an internal call and without the query, so that the whole item is checked rather than a projection.
  // The method then runs as requested, with its query
  let item
  if (is.function(service.get)) {
    const { provider, query, ...internalParams } = params
    item = await service.get(id, { ...internalParams, checkAuthorization: false })
  }
  if (!is.object(item)) {
    logger.debug(`no item of ${subjectType} to check, an unconditional access is required`)
    // Replacing an unknown item would remove fields which cannot be checked
    if (method === 'update' || !isUnconditional(ability, method, subjectType, attributes, fields)) throw forbidden(method, subjectType)
    return
  }
  // Replaced, the item loses the fields missing from data: they are written too
  const writtenFields = method === 'update'
    ? [...new Set([...fields, ...Object.keys(item).filter(key => key !== idField)])]
    : fields
  if (!isAllowedOn(ability, method, subjectType, item, attributes, writtenFields)) throw forbidden(method, subjectType)
  // The item as written must be allowed too, so that it cannot leave the items the actor may write
  if (writes) {
    const written = method === 'patch' ? { ...item, ...data } : { ...data, [idField]: item[idField] }
    if (!isAllowedOn(ability, method, subjectType, written, attributes)) throw forbidden(method, subjectType)
  }
}

// Checks external calls against the abilities of their actor, which are then available as params.ability.
// CASL restrictions on fields only apply to writes (create, update, patch): read results are not projected
// according to them, so that applications remain responsible for protecting sensitive fields on reads
export function authorize (options = {}) {
  assert.that(
    options,
    value => is.plainObject(value) && conform.schema(value, AUTHORIZE_OPTIONS_SCHEMA),
    'invalid authorize options'
  )
  const { service = 'authorizations', target = defaultTarget, getActor = defaultGetActor } = options

  return async function authorizeHook (context) {
    // Not an assertion: used as an after hook it would let every call through in production too
    ensure.that(context.type, type => type === 'before', 'authorize must be used as a before hook', Error)
    const { params } = context
    const resolved = mustCheck(params) ? target(context) : undefined
    if (is.nil(resolved)) {
      markAuthorized(context)
      return context
    }
    assert.that(
      resolved,
      value => is.plainObject(value) && conform.schema(value, TARGET_SCHEMA),
      'invalid authorization target'
    )
    const authorizationCall = isAuthorizationCall(context)
    if (authorizationCall) {
      ensure.that(
        getAuthorizationRequest(params),
        request => request?.method === context.method,
        'no authorization request resolved: authorize must run after resolveAuthorization on an authorization service',
        Error
      )
    }
    // An authorization service evaluates its calls with its own engine
    const { authorization } = authorizationCall ? context.service : context.app.service(service)
    const ability = await authorization.getAbility(await getActor(context))
    params.ability = ability
    if (!hasServiceAccess(ability, resolved.path)) {
      throw new Forbidden(`You are not allowed to access service ${[resolved.path].flat()[0]}`)
    }
    if (authorizationCall) checkRequest(context, ability, resolved)
    else if (is.nil(context.id)) checkWithoutId(context, ability, resolved)
    else await checkWithId(context, ability, resolved)
    markAuthorized(context)
    return context
  }
}
