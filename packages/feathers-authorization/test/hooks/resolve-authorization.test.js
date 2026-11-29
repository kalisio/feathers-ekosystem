import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemoryService } from '@feathersjs/memory'
import { AuthorizationService, getAuthorizationRequest, resolveAuthorization } from '../../src/index.js'
import { createApp, createData } from '../fixtures.js'

const data = { scope: 'authorizations', permissions: 'member', subjects: 'other', subjectsService: 'users', resource: 'm2', resourcesService: 'messages' }
const query = { scope: 'authorizations', subjects: 'member', subjectsService: 'users', resourcesService: 'messages' }

const errorMessage = 'no authorization request resolved'

describe('feathers-authorization:hooks:resolveAuthorization', () => {
  let app, users, messages, authorizations

  beforeEach(async () => {
    ({ app } = await createApp())
    await createData(app)
    users = app.service('users')
    messages = app.service('messages')
    authorizations = app.service('authorizations')
  })

  // Registers a business hook on the authorization service, as an application would
  const onAuthorizations = (method, hook) => authorizations.hooks({ before: { [method]: [hook] } })

  describe('placement', () => {
    it('must be used as a before hook on an authorization service', async () => {
      await expect(resolveAuthorization()({ type: 'after', service: authorizations, method: 'create', params: {} }))
        .rejects.toThrow('resolveAuthorization must be used as a before hook')
    })

    it('is a no-op on other services and methods, whatever the hook type', async () => {
      const context = { type: 'after', service: messages, method: 'create', params: {} }
      await expect(resolveAuthorization()(context)).resolves.toBe(context)
      let request
      messages.hooks({ before: { create: [context => { request = getAuthorizationRequest(context.params) }] } })
      await messages.create({ _id: 'm4' })
      expect(request).toBeUndefined()
    })

    it('is required by the service methods', async () => {
      const { app } = await createApp({ hooks: {} })
      await createData(app)
      await expect(app.service('authorizations').create(data)).rejects.toThrow(errorMessage)
      await expect(app.service('authorizations').remove('m1', { query })).rejects.toThrow(errorMessage)
      expect((await app.service('users').get('other')).authorizations).toBeUndefined()
    })

    it('can be registered on the authorization service only', async () => {
      const { app } = await createApp({ hooks: {} })
      await createData(app)
      app.service('authorizations').hooks({ before: { create: [resolveAuthorization()] } })
      await app.service('authorizations').create(data)
      expect((await app.service('users').get('other')).authorizations).toHaveLength(1)
    })

    it('resolves a request which only the same method executes', async () => {
      const { app } = await createApp({ hooks: {} })
      await createData(app)
      app.service('authorizations').hooks({ before: { create: [resolveAuthorization()] } })
      const params = {}
      await app.service('authorizations').create(data, params)
      await expect(app.service('authorizations').remove('m2', { ...params, query })).rejects.toThrow(errorMessage)
      await expect(app.service('authorizations').remove('m2', Object.assign(params, { query }))).rejects.toThrow(errorMessage)
    })
  })

  describe('request', () => {
    it('is resolved before the application hooks', async () => {
      let request
      onAuthorizations('create', context => { request = getAuthorizationRequest(context.params) })
      await authorizations.create(data)
      expect(request).toEqual({
        method: 'create',
        scope: 'authorizations',
        permissions: 'member',
        context: undefined,
        subjectsService: users,
        resourcesService: messages,
        subjectsServicePath: 'users',
        resourcesServicePath: 'messages',
        resource: { _id: 'm2', title: 'Second' },
        subjects: [{ _id: 'other' }]
      })
    })

    it('is resolved for remove from the id and the query', async () => {
      let request
      onAuthorizations('remove', context => { request = getAuthorizationRequest(context.params) })
      await authorizations.remove('m1', { query })
      expect(request).toMatchObject({ method: 'remove', scope: 'authorizations', resource: { _id: 'm1' }, subjects: [{ _id: 'member' }] })
      expect(request).not.toHaveProperty('permissions')
    })

    it('lets application hooks veto the operation before any write', async () => {
      onAuthorizations('create', context => {
        if (getAuthorizationRequest(context.params).subjects.length > 1) throw new Error('quota exceeded')
      })
      await expect(authorizations.create({ ...data, subjects: ['other', 'member'] })).rejects.toThrow('quota exceeded')
      expect((await users.get('other')).authorizations).toBeUndefined()
    })

    it('fetches and writes each designated subject once', async () => {
      const getSpy = vi.spyOn(users, 'get')
      const patchSpy = vi.spyOn(users, 'patch')
      await authorizations.create({ ...data, subjects: ['other', 'other'] })
      expect(getSpy).toHaveBeenCalledOnce()
      expect(patchSpy).toHaveBeenCalledOnce()
    })

    it('holds the paths of the services, however they are given', async () => {
      let request
      onAuthorizations('create', context => { request = getAuthorizationRequest(context.params) })
      await authorizations.create({ ...data, subjectsService: undefined, resourcesService: undefined }, { subjectsService: users, resourcesService: messages })
      expect(request).toMatchObject({ subjectsServicePath: 'users', resourcesServicePath: 'messages' })
    })

    it('holds the paths of the services relative to the mount point', async () => {
      const { app } = await createApp({ hooks: { before: { all: [resolveAuthorization()] } } })
      for (const path of ['api/users', 'api/org/messages', 'api/org/users']) app.use(path, new MemoryService({ id: '_id' }))
      app.use('api/authorizations', new AuthorizationService({ authorization: app.service('authorizations').authorization, scopes: ['authorizations'] }))
      app.use('api/org/authorizations', new AuthorizationService({ authorization: app.service('authorizations').authorization, scopes: ['authorizations'] }))
      await app.service('api/org/messages').create({ _id: 'm1' })
      for (const path of ['api/users', 'api/org/users']) await app.service(path).create({ _id: 'other' })
      const requests = {}
      for (const path of ['api/authorizations', 'api/org/authorizations']) {
        app.service(path).hooks({ before: { create: [context => { requests[path] = getAuthorizationRequest(context.params) }] } })
      }
      const request = { scope: 'authorizations', permissions: 'member', subjects: 'other', resource: 'm1' }
      // Designated by name, or given as instances
      await app.service('api/authorizations').create({ ...request, subjectsService: 'users', resourcesService: 'org/messages' })
      expect(requests['api/authorizations']).toMatchObject({ subjectsServicePath: 'users', resourcesServicePath: 'org/messages' })
      await app.service('api/org/authorizations').create(request, { subjectsService: app.service('api/users'), resourcesService: app.service('api/org/messages') })
      // A service outside of the parent of the mount point has no path for the rules
      expect(requests['api/org/authorizations']).toMatchObject({ subjectsServicePath: undefined, resourcesServicePath: 'messages' })
    })

    it('uses the objects and services given by the server in params, then removes them', async () => {
      const getSpy = vi.spyOn(messages, 'get')
      let params, request
      onAuthorizations('create', context => { params = context.params; request = getAuthorizationRequest(context.params) })
      const subjects = [await users.get('other')]
      const resource = { _id: 'm2', title: 'Second' }
      await authorizations.create({ scope: 'authorizations', permissions: 'member' }, {
        subjectsService: users, resourcesService: messages, subjects, resource
      })
      expect(getSpy).not.toHaveBeenCalled()
      expect(request.resource).toBe(resource)
      expect(request.subjects).toBe(subjects)
      for (const key of ['subjects', 'resource', 'subjectsService', 'resourcesService']) expect(params).not.toHaveProperty(key)
      expect((await users.get('other')).authorizations).toHaveLength(1)
    })

    it('requires valid ids on the objects given by the server', async () => {
      const params = { subjectsService: users, resourcesService: messages }
      const request = { scope: 'authorizations', permissions: 'member' }
      await expect(authorizations.create(request, { ...params, subjects: [{ _id: 'other' }], resource: { title: 'Second' } }))
        .rejects.toThrow('resource must have a valid _id')
      await expect(authorizations.create(request, { ...params, subjects: [{ _id: {} }], resource: { _id: 'm2' } }))
        .rejects.toThrow('subjects must be documents with a valid _id')
      await expect(authorizations.create(request, { ...params, subjects: { _id: 'other' }, resource: { _id: 'm2' } }))
        .rejects.toThrow('subjects must be documents with a valid _id')
    })
  })

  describe('params', () => {
    it('keep the request from resolution to the end of the call', async () => {
      const seen = {}
      // Application hooks also run on the internal calls made to the subjects and resources services
      const record = stage => context => {
        if (context.path === 'authorizations') seen[stage] = getAuthorizationRequest(context.params)
      }
      app.hooks({ before: { all: [record('application before')] }, after: { all: [record('application after')] } })
      authorizations.hooks({
        around: { create: [async (context, next) => { record('service around')(context); await next() }] },
        before: { create: [record('service before')] },
        after: { create: [record('service after')] }
      })
      await authorizations.create(data)
      const requests = Object.values(seen)
      expect(requests).toHaveLength(5)
      expect(requests[0]).toBeDefined()
      for (const request of requests) expect(request).toBe(requests[0])
    })

    it('do not serialize the request', async () => {
      let params, serialized
      onAuthorizations('create', context => { params = context.params })
      // As feathers-sync does on service events
      authorizations.on('created', (result, context) => {
        const { app, service, self, ...rest } = context.toJSON()
        serialized = JSON.parse(JSON.stringify(rest))
      })
      await authorizations.create(data, { user: { _id: 'owner' } })
      expect(getAuthorizationRequest(params)).toBeDefined()
      expect(JSON.parse(JSON.stringify(params))).toEqual({ user: { _id: 'owner' } })
      expect(serialized.params).toEqual({ user: { _id: 'owner' } })
    })

    it('can hold service instances given by the server', async () => {
      // Like KDK services, which keep a reference to the application
      class AppAwareService extends MemoryService {
        setup (app) { this.app = app }
      }
      app.use('members', new AppAwareService({ id: '_id' }))
      await app.service('members').create({ _id: 'other' })
      let serialized
      authorizations.on('created', (result, context) => {
        const { app, service, self, ...rest } = context.toJSON()
        serialized = JSON.stringify(rest)
      })
      await authorizations.create({ ...data, subjectsService: undefined }, { subjectsService: app.service('members') })
      expect(serialized).toBeDefined()
    })

    it('do not carry the request to a copy', async () => {
      let copy
      onAuthorizations('create', context => {
        context.params = { ...context.params }
        copy = context.params
      })
      await expect(authorizations.create(data)).rejects.toThrow(errorMessage)
      expect(getAuthorizationRequest(copy)).toBeUndefined()
    })

    it('reused for several calls are resolved again for each of them', async () => {
      const params = { query }
      await authorizations.remove('m1', params)
      const first = getAuthorizationRequest(params)
      await authorizations.remove('m2', params)
      expect(getAuthorizationRequest(params)).not.toBe(first)
      expect(getAuthorizationRequest(params).resource._id).toBe('m2')
    })
  })
})
