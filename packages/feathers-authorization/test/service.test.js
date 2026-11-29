import { describe, it, expect, beforeEach, vi } from 'vitest'
import { feathers } from '@feathersjs/feathers'
import { MemoryService } from '@feathersjs/memory'
import { permissions } from '@kalisio/common-authorization'
import { AssertionError } from '@kalisio/common-core/predicates'
import { AuthorizationService, resolveAuthorization } from '../src/index.js'
import { createApp, createAuthorization, createData, external, entry } from './fixtures.js'

const request = { scope: 'authorizations', subjectsService: 'users', resourcesService: 'messages' }

describe('feathers-authorization:service', () => {
  let app, authorization, service, users, messages

  beforeEach(async () => {
    ({ app, authorization } = await createApp())
    await createData(app)
    service = app.service('authorizations')
    users = app.service('users')
    messages = app.service('messages')
  })

  const canRead = async (userId, messageId) => {
    const ability = await authorization.getAbility(await users.get(userId))
    return permissions.can(ability, 'read', 'messages', { _id: messageId })
  }

  describe('constructor', () => {
    const create = options => () => new AuthorizationService({ authorization, scopes: ['organizations'], ...options })

    it('checks its options as a developer contract', () => {
      expect(create({ authorization: undefined })).toThrow(AssertionError)
    })

    it('requires an authorization engine', () => {
      expect(() => new AuthorizationService()).toThrow('invalid authorization service options')
      expect(create({ authorization: undefined })).toThrow('invalid authorization service options')
      expect(create({ authorization: {} })).toThrow('invalid authorization service options')
    })

    it('requires scopes', () => {
      expect(create({ scopes: undefined })).toThrow('invalid authorization service options')
      expect(create({ scopes: [] })).toThrow('invalid authorization service options')
      expect(create({ scopes: 'organizations' })).toThrow('invalid authorization service options')
    })

    it('only accepts identifiers as scope names', () => {
      for (const name of [
        '', ' ', '$set', 'foo$bar', 'profile.organizations', 'organizations.', 'user-tags', '1groups',
        'with space', ' groups', 'groups ', 'tab\t', 'line\n', 'null\u0000', 'del\u007f', 'é',
        ['groups'], 1, null, undefined
      ]) {
        expect(create({ scopes: ['groups', name] }), JSON.stringify(name)).toThrow('invalid authorization service options')
      }
      expect(create({ scopes: ['organizations', 'groups', 'userTags', 'user_tags', '_private', 'tags2'] })).not.toThrow()
    })

    it('rejects scope names with a special meaning on objects', () => {
      for (const name of [
        '__proto__', 'constructor', 'prototype', 'toString', 'toLocaleString', 'valueOf', 'hasOwnProperty',
        'isPrototypeOf', 'propertyIsEnumerable', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'
      ]) {
        expect(create({ scopes: [name] }), name).toThrow('invalid authorization service options')
      }
    })

    it('only accepts unique scopes', () => {
      expect(create({ scopes: ['organizations', 'groups', 'organizations'] })).toThrow('invalid authorization service options')
    })

    it('requires getContext to be a function', () => {
      expect(create({ getContext: 'context' })).toThrow('invalid authorization service options')
    })

    it('rejects unknown options', () => {
      // getService has been replaced by the resolution relative to the mount point
      expect(create({ getService: name => app.service(name) })).toThrow('invalid authorization service options')
    })

    it('copies the scopes given in options', () => {
      const scopes = ['organizations']
      const service = new AuthorizationService({ authorization, scopes })
      scopes.push('groups')
      expect(service.scopes.has('organizations')).toBe(true)
      expect(service.scopes.has('groups')).toBe(false)
    })

    it('holds the injected engine', () => {
      expect(service.authorization).toBe(authorization)
    })
  })

  describe('setup', () => {
    async function createMountedApp (path) {
      const app = feathers()
      app.hooks({ before: { all: [resolveAuthorization()] } })
      for (const name of ['api/users', 'api/messages', 'api/org/users', 'api/org/messages']) {
        app.use(name, new MemoryService({ id: '_id' }))
      }
      app.use(path, new AuthorizationService({ authorization: createAuthorization(), scopes: ['authorizations'] }))
      await app.setup()
      await app.service('api/messages').create({ _id: 'm1', scope: 'global' })
      await app.service('api/org/messages').create({ _id: 'm1', scope: 'org' })
      for (const name of ['api/users', 'api/org/users']) await app.service(name).create({ _id: 'other' })
      return app
    }

    const grantOther = (app, path, data = {}) => app.service(path).create({ ...request, permissions: 'member', subjects: 'other', resource: 'm1', ...data })

    it('stores the mount point', () => {
      expect(service.app).toBe(app)
      expect(service.path).toBe('authorizations')
      expect(service.basePath).toBe('')
    })

    it('resolves service names relative to the mount point', async () => {
      const app = await createMountedApp('api/authorizations')
      expect(app.service('api/authorizations').basePath).toBe('api')
      await grantOther(app, 'api/authorizations')
      expect((await app.service('api/users').get('other')).authorizations).toEqual([expect.objectContaining({ scope: 'global' })])
      // Names may include a context
      await grantOther(app, 'api/authorizations', { subjectsService: 'org/users', resourcesService: 'org/messages' })
      expect((await app.service('api/org/users').get('other')).authorizations).toEqual([expect.objectContaining({ scope: 'org' })])
    })

    it('resolves service names in the context of a contextual mount point', async () => {
      const app = await createMountedApp('api/org/authorizations')
      await grantOther(app, 'api/org/authorizations')
      expect((await app.service('api/org/users').get('other')).authorizations).toHaveLength(1)
      expect((await app.service('api/users').get('other')).authorizations).toBeUndefined()
    })

    it('rejects unsafe service paths before resolving them', async () => {
      const app = await createMountedApp('api/authorizations')
      const authorizations = app.service('api/authorizations')
      const grant = data => authorizations.create({ ...request, permissions: 'member', subjects: 'other', resource: 'm1', ...data })
      const resolveSpy = vi.spyOn(app, 'service')
      for (const subjectsService of [
        '', ' ', '/users', 'users/', '/org/users', 'org//users', '.', '..', './users', '../users', 'org/../users',
        'org/./users', 'org\\users', 'C:users', 'c:/users', 'tab\tusers', 'null\u0000', ['users'], 1, null
      ]) {
        resolveSpy.mockClear()
        await expect(grant({ subjectsService }), JSON.stringify(subjectsService))
          .rejects.toMatchObject({ name: 'BadRequest', message: 'subjectsService must be a relative service path' })
        // Rejected before any resolution
        expect(resolveSpy).not.toHaveBeenCalled()
      }
      await expect(grant({ resourcesService: '../messages' }))
        .rejects.toMatchObject({ name: 'BadRequest', message: 'resourcesService must be a relative service path' })
    })

    it('cannot designate a service outside of the mount point', async () => {
      const app = await createMountedApp('api/org/authorizations')
      // Safe relative paths, but resolved below api/org
      for (const subjectsService of ['api/users', 'unknown']) {
        await expect(grantOther(app, 'api/org/authorizations', { subjectsService }), subjectsService)
          .rejects.toMatchObject({ name: 'BadRequest', message: `subjectsService ${subjectsService} cannot be found` })
      }
    })
  })

  describe('create', () => {
    it('stores a copy of the resource with the permissions in the scope of the subjects', async () => {
      const result = await service.create({ ...request, permissions: 'member', subjects: 'other', resource: 'm2' })
      expect(result).toEqual([expect.objectContaining({ _id: 'other' })])
      expect((await users.get('other')).authorizations).toEqual([{ _id: 'm2', title: 'Second', permissions: 'member' }])
    })

    it('grants several subjects', async () => {
      await service.create({ ...request, permissions: 'member', subjects: ['other', 'owner'], resource: 'm3' })
      expect(await canRead('other', 'm3')).toBe(true)
      expect(await canRead('owner', 'm3')).toBe(true)
    })

    it('invalidates the cached abilities of the subjects', async () => {
      expect(await canRead('other', 'm2')).toBe(false)
      await service.create({ ...request, permissions: 'member', subjects: 'other', resource: 'm2' })
      expect(await canRead('other', 'm2')).toBe(true)
    })

    it('changes existing permissions', async () => {
      await service.create({ ...request, permissions: 'manager', subjects: 'member', resource: 'm1' })
      expect((await users.get('member')).authorizations).toEqual([entry('manager', 'm1')])
    })

    it('accepts query parameters', async () => {
      await service.create({ resource: 'm2' }, { query: { ...request, permissions: 'member', subjects: 'other' } })
      expect(await canRead('other', 'm2')).toBe(true)
    })

    it('only writes the scopes of the service', async () => {
      await users.patch('other', { email: 'other@kalisio.com' })
      for (const scope of [undefined, 'email', '__proto__', 'constructor']) {
        await expect(service.create({ ...request, scope, permissions: 'member', subjects: 'other', resource: 'm2' }), String(scope))
          .rejects.toMatchObject({ name: 'BadRequest' })
      }
      expect(await users.get('other')).toEqual({ _id: 'other', email: 'other@kalisio.com' })
    })

    it('only grants registered roles, whoever the caller is', async () => {
      const data = { ...request, subjects: 'other', resource: 'm2' }
      const owner = await users.get('owner')
      for (const permissions of [undefined, '', 'administrator', 'constructor']) {
        await expect(service.create({ ...data, permissions }), String(permissions)).rejects.toMatchObject({ name: 'BadRequest' })
        await expect(service.create({ ...data, permissions }, external(owner))).rejects.toMatchObject({ name: 'BadRequest' })
      }
      authorization.roles.register('administrator', {})
      await service.create({ ...data, permissions: 'administrator' })
      expect((await users.get('other')).authorizations[0].permissions).toBe('administrator')
    })

    it('only executes external requests authorized by the authorize hook', async () => {
      // The fixture registers resolveAuthorization only
      await expect(service.create({ ...request, permissions: 'member', subjects: 'other', resource: 'm1' }, external(await users.get('owner'))))
        .rejects.toThrow('external authorization request not authorized')
      await expect(service.remove('m1', external(await users.get('owner'), { query: { ...request, subjects: 'member' } })))
        .rejects.toThrow('external authorization request not authorized')
      expect((await users.get('other')).authorizations).toBeUndefined()
      expect((await users.get('member')).authorizations).toEqual([entry('member', 'm1')])
    })

    it('stores the context of the resources', async () => {
      const getContext = vi.fn(() => 'organization')
      const { app } = await createApp({ serviceOptions: { getContext } })
      await createData(app)
      await app.service('authorizations').create({ ...request, permissions: 'member', subjects: ['other', 'member'], resource: 'm2' })
      // Once per call, with the resources service
      expect(getContext).toHaveBeenCalledOnce()
      expect(getContext).toHaveBeenCalledWith(app.service('messages'))
      expect((await app.service('users').get('other')).authorizations[0].context).toBe('organization')
    })

    it('stores no context when getContext returns undefined', async () => {
      const { app } = await createApp({ serviceOptions: { getContext: () => undefined } })
      await createData(app)
      await app.service('authorizations').create({ ...request, permissions: 'member', subjects: 'other', resource: 'm2' })
      expect((await app.service('users').get('other')).authorizations[0]).not.toHaveProperty('context')
    })

    it('requires getContext to return a non-empty string or undefined', async () => {
      const objectId = { toHexString: () => '507f1f77bcf86cd799439011' }
      for (const context of [null, '', 42, objectId, { _id: 'organization' }]) {
        const { app } = await createApp({ serviceOptions: { getContext: () => context } })
        await createData(app)
        await expect(app.service('authorizations').create({ ...request, permissions: 'member', subjects: 'other', resource: 'm2' }), String(context))
          .rejects.toThrow('getContext must return a non-empty string or undefined')
        // Nothing is written
        expect((await app.service('users').get('other')).authorizations).toBeUndefined()
      }
    })

    describe('context', () => {
      async function createAppWithContext (context) {
        const { app } = await createApp({ serviceOptions: { getContext: () => context } })
        await createData(app)
        return app
      }

      const grantOther = (app, permissions = 'member') =>
        app.service('authorizations').create({ ...request, permissions, subjects: 'other', resource: 'm2' })
      const getEntry = async app => (await app.service('users').get('other')).authorizations[0]

      it('ignores a context held by the resource', async () => {
        for (const context of [undefined, 'organization']) {
          const app = await createAppWithContext(context)
          await app.service('messages').patch('m2', { context: { _id: 'stale' } })
          await grantOther(app)
          const stored = await getEntry(app)
          if (context) expect(stored.context).toBe(context)
          else expect(stored).not.toHaveProperty('context')
        }
      })

      it('normalizes the context of existing permissions', async () => {
        const objectId = { _bsontype: 'ObjectId', toHexString: () => '507f1f77bcf86cd799439011' }
        for (const context of [undefined, 'organization']) {
          const app = await createAppWithContext(context)
          await app.service('users').patch('other', { authorizations: [{ _id: 'm2', permissions: 'member', context: objectId }] })
          await grantOther(app, 'manager')
          const stored = await getEntry(app)
          expect(stored.permissions).toBe('manager')
          if (context) expect(stored.context).toBe(context)
          else expect(stored).not.toHaveProperty('context')
        }
      })
    })

    it('never takes a property which is not an array for a scope', async () => {
      for (const invalid of ['member', null, { _id: 'm1' }]) {
        await users.patch('other', { authorizations: invalid })
        await expect(service.create({ ...request, permissions: 'member', subjects: 'other', resource: 'm2' }), JSON.stringify(invalid))
          .rejects.toThrow('authorizations must be an array')
        expect((await users.get('other')).authorizations).toEqual(invalid)
      }
    })

    it('uses the services and objects given by the server in params', async () => {
      const getSpy = vi.spyOn(messages, 'get')
      await service.create({ scope: 'authorizations', permissions: 'member' }, {
        subjectsService: users,
        resourcesService: messages,
        subjects: [await users.get('other')],
        resource: { _id: 'm2', title: 'Second' }
      })
      expect(getSpy).not.toHaveBeenCalled()
      expect(await canRead('other', 'm2')).toBe(true)
    })

    it('grants every subject on an internal call without subjects', async () => {
      const result = await service.create({ ...request, permissions: 'member', resource: 'm3' })
      expect(result).toHaveLength(4)
    })

    it('validates the designation of subjects and resources', async () => {
      const data = { ...request, permissions: 'member', subjects: 'other', resource: 'm2' }
      for (const invalid of [
        { subjectsService: 'unknown' },
        { resourcesService: undefined },
        { resource: { _id: 'm2' } },
        { subjects: [] },
        { subjects: [{ _id: 'other' }] }
      ]) {
        await expect(service.create({ ...data, ...invalid })).rejects.toMatchObject({ name: 'BadRequest' })
      }
      await expect(service.create({ ...data, resource: 'unknown' })).rejects.toMatchObject({ name: 'NotFound' })
    })
  })

  describe('remove', () => {
    it('removes the permissions of the subjects on a resource', async () => {
      await service.remove('m1', { query: { ...request, subjects: 'member' } })
      expect((await users.get('member')).authorizations).toEqual([])
      expect(await canRead('member', 'm1')).toBe(false)
    })

    it('only writes the scopes of the service', async () => {
      await expect(service.remove('m1', { query: { ...request, scope: 'email', subjects: 'member' } }))
        .rejects.toMatchObject({ name: 'BadRequest' })
    })

    it('never takes a property which is not an array for a scope', async () => {
      await users.patch('other', { authorizations: 'member' })
      await expect(service.remove('m1', { query: { ...request, subjects: 'other' } })).rejects.toThrow('authorizations must be an array')
      expect((await users.get('other')).authorizations).toBe('member')
    })

    it('compares ids whatever their type', async () => {
      // Shaped as a BSON ObjectId: an instance with _bsontype and toHexString
      class ObjectId {
        constructor (hex) { this.hex = hex }
        get _bsontype () { return 'ObjectId' }
        toHexString () { return this.hex }
      }
      const objectId = hex => new ObjectId(hex)
      const subject = { _id: 'other', authorizations: [{ _id: objectId('m1'), permissions: 'member' }, { _id: 2, permissions: 'member' }] }
      // Removed by ObjectId, then by number
      let [patched] = await service.remove('m1', { query: request, subjects: [subject] })
      expect(patched.authorizations).toEqual([{ _id: 2, permissions: 'member' }])
      ;[patched] = await service.remove('2', { query: request, subjects: [patched], resource: { _id: '2' } })
      expect(patched.authorizations).toEqual([])
      // A plain object merely providing toHexString is not an ObjectId
      const lookalike = { _id: 'other', authorizations: [{ _id: { toHexString: () => 'm1' }, permissions: 'member' }] }
      ;[patched] = await service.remove('m1', { query: request, subjects: [lookalike] })
      expect(patched).toBe(lookalike)
    })

    it('leaves subjects without permissions unchanged', async () => {
      const patchSpy = vi.spyOn(users, 'patch')
      const [subject] = await service.remove('m1', { query: { ...request, subjects: 'other' } })
      expect(subject._id).toBe('other')
      expect(patchSpy).not.toHaveBeenCalled()
    })

    it('removes the permissions of every subject on an internal call without subjects', async () => {
      await service.remove('m1', { query: request })
      for (const id of ['owner', 'manager', 'member']) expect(await canRead(id, 'm1')).toBe(false)
      expect(await canRead('manager', 'm2')).toBe(true)
    })
  })

  describe('external calls', () => {
    it('require subjects', async () => {
      const user = await users.get('owner')
      await expect(service.create({ ...request, permissions: 'member', resource: 'm1' }, external(user)))
        .rejects.toMatchObject({ name: 'BadRequest' })
      await expect(service.remove('m1', external(user, { query: request })))
        .rejects.toMatchObject({ name: 'BadRequest' })
    })

    it('cannot give objects in place of ids', async () => {
      const user = await users.get('owner')
      await expect(service.create({ ...request, permissions: 'member', subjects: 'other', resource: { _id: 'm1', permissions: 'owner' } }, external(user)))
        .rejects.toMatchObject({ name: 'BadRequest' })
    })
  })
})
