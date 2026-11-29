import { assert, conform, is, optional } from '@kalisio/common-core/predicates'

const OPTIONS_SCHEMA = {
  // Path of the authorization service holding the engine
  service: optional(is.nonEmptyString)
}

// Invalidates the cached abilities of the items of a call, e.g. users whose properties used by the rules changed
export function invalidateAbilities (options = {}) {
  assert.that(
    options,
    value => is.plainObject(value) && conform.schema(value, OPTIONS_SCHEMA),
    'invalid invalidateAbilities options'
  )
  const { service = 'authorizations' } = options

  return function invalidateAbilitiesHook (context) {
    assert.that(context.type, type => type === 'after', 'invalidateAbilities must be used as an after hook')
    const { authorization } = context.app.service(service)
    const { result, method } = context
    const items = method === 'find' && is.array(result?.data) ? result.data : result
    for (const item of [items].flat()) {
      if (is.object(item)) authorization.invalidateAbility(item)
    }
    return context
  }
}
