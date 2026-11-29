import { describe, it, expect, beforeEach } from 'vitest'
import { feathers } from '@feathersjs/feathers'
import { MemoryService } from '@feathersjs/memory'
import { permissions } from '@kalisio/common-authorization'
import { AssertionError } from '@kalisio/common-core/predicates'
import { AuthorizationService, invalidateAbilities } from '../../src/index.js'
import { OPERATORS, createApp, createAuthorization, createData, entry } from '../fixtures.js'

describe('feathers-authorization:hooks:invalidateAbilities', () => {
  let app, authorization, users

  beforeEach(async () => {
    ({ app, authorization } = await createApp())
    await createData(app)
    users = app.service('users')
  })

  const canRead = async (id, message) =>
    permissions.can(await authorization.getAbility(await users.get(id)), 'read', 'messages', { _id: message })

  it('validates its options', () => {
    expect(() => invalidateAbilities({ service: 1 })).toThrow('invalid invalidateAbilities options')
    expect(() => invalidateAbilities({ service: '' })).toThrow('invalid invalidateAbilities options')
  })

  it('must be used as an after hook', async () => {
    users.hooks({ before: { patch: [invalidateAbilities()] } })
    await expect(users.patch('other', { name: 'Other' })).rejects.toThrow(AssertionError)
  })

  it('invalidates the cached abilities of the item', async () => {
    expect(await canRead('other', 'm3')).toBe(false)
    await users.patch('other', { authorizations: [entry('member', 'm3')] })
    // Stale until invalidated
    expect(await canRead('other', 'm3')).toBe(false)
    users.hooks({ after: { patch: [invalidateAbilities()] } })
    await users.patch('other', { authorizations: [entry('member', 'm3')] })
    expect(await canRead('other', 'm3')).toBe(true)
  })

  it('invalidates the cached abilities of several items', async () => {
    for (const id of ['other', 'member']) expect(await canRead(id, 'm3')).toBe(false)
    users.hooks({ after: { patch: [invalidateAbilities()] } })
    await users.patch(null, { authorizations: [entry('member', 'm3')] }, { query: { _id: { $in: ['other', 'member'] } } })
    for (const id of ['other', 'member']) expect(await canRead(id, 'm3')).toBe(true)
  })

  it('invalidates the cached abilities of a page of items', async () => {
    const app = feathers()
    app.use('users', new MemoryService({ id: '_id', multi: true, operators: OPERATORS, paginate: { default: 10 } }))
    app.use('authorizations', new AuthorizationService({ authorization, scopes: ['authorizations'] }))
    await app.setup()
    const users = app.service('users')
    await users.create({ _id: 'other' })
    const user = await users.get('other')
    await authorization.getAbility(user)
    users.hooks({ after: { find: [invalidateAbilities()] } })
    await users.patch('other', { authorizations: [entry('member', 'm3')] })
    // Stale until a find returns the user
    expect(permissions.can(await authorization.getAbility(await users.get('other')), 'read', 'messages', { _id: 'm3' })).toBe(false)
    expect(await users.find({ query: { _id: 'other' } })).toMatchObject({ total: 1 })
    expect(permissions.can(await authorization.getAbility(await users.get('other')), 'read', 'messages', { _id: 'm3' })).toBe(true)
  })

  it('uses the engine of the authorization service given in options', async () => {
    const other = createAuthorization()
    app.use('api/authorizations', new AuthorizationService({ authorization: other, scopes: ['authorizations'] }))
    users.hooks({ after: { patch: [invalidateAbilities({ service: 'api/authorizations' })] } })
    const user = await users.get('other')
    await other.getAbility(user)
    await authorization.getAbility(user)
    await users.patch('other', { authorizations: [entry('member', 'm3')] })
    const patched = await users.get('other')
    // Only the cache of the given engine is invalidated
    expect(permissions.can(await other.getAbility(patched), 'read', 'messages', { _id: 'm3' })).toBe(true)
    expect(permissions.can(await authorization.getAbility(patched), 'read', 'messages', { _id: 'm3' })).toBe(false)
  })

  it('ignores results which are not items', async () => {
    app.use('counts', { async create () { return 42 } })
    app.service('counts').hooks({ after: { create: [invalidateAbilities()] } })
    expect(await app.service('counts').create({})).toBe(42)
  })
})
