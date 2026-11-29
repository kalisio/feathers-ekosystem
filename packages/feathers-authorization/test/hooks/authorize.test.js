import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemoryService } from '@feathersjs/memory'
import { Authorization, permissions } from '@kalisio/common-authorization'
import { AuthorizationService, authorize, resolveAuthorization } from '../../src/index.js'
import { ALIASES, createApp, createData, external, entry } from '../fixtures.js'

const ids = items => items.map(item => item._id).sort()

// An engine with a single hook, without cache
function createAuthorizationWith (hook) {
  const authorization = new Authorization({ aliases: ALIASES })
  authorization.registerHook('test', hook)
  return authorization
}

describe('feathers-authorization:hooks:authorize', () => {
  describe('services', () => {
    let app, users, messages, captured

    beforeEach(async () => {
      ({ app } = await createApp({ hooks: { before: { all: [resolveAuthorization(), authorize()] } } }))
      await createData(app)
      users = app.service('users')
      messages = app.service('messages')
      // Service hooks run after application hooks
      messages.hooks({ before: { all: [context => { captured = context.params }] } })
    })

    const as = async (id, params = {}) => external(await users.get(id), params)

    it('validates its options', () => {
      expect(() => authorize({ service: '' })).toThrow('invalid authorize options')
      expect(() => authorize({ target: 'messages' })).toThrow('invalid authorize options')
    })

    it('must be used as a before hook', async () => {
      const { app } = await createApp({ hooks: { after: { all: [authorize()] } } })
      await expect(app.service('messages').find(external())).rejects.toThrow('authorize must be used as a before hook')
    })

    it('trusts internal calls', async () => {
      expect(await messages.find()).toHaveLength(3)
      expect(captured.ability).toBeUndefined()
    })

    it('sets the ability of the actor', async () => {
      await messages.find(await as('member'))
      expect(permissions.can(captured.ability, 'read', 'messages', { _id: 'm1' })).toBe(true)
    })

    it('denies access to a service without rule', async () => {
      await expect(messages.find(external())).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await users.find(external())).toHaveLength(0)
    })

    it('restricts find to the allowed items', async () => {
      expect(ids(await messages.find(await as('member')))).toEqual(['m1'])
      expect(ids(await messages.find(await as('manager')))).toEqual(['m1', 'm2'])
    })

    it('does not let the query widen the allowed items', async () => {
      const params = await as('member')
      for (const query of [
        { _id: 'm2' },
        { $or: [{ _id: 'm2' }, { _id: 'm3' }] },
        { $and: [{ _id: 'm2' }] },
        { $and: { _id: 'm3' } }
      ]) {
        expect(await messages.find({ ...params, query })).toEqual([])
      }
    })

    it('returns no item when none is allowed', async () => {
      expect(await messages.find(await as('other'))).toEqual([])
      const { app } = await createApp({ paginate: { default: 10, max: 50 }, hooks: { before: { all: [resolveAuthorization(), authorize()] } } })
      await createData(app)
      const other = await app.service('users').get('other')
      expect(await app.service('messages').find(external(other))).toEqual({ total: 0, limit: 10, skip: 0, data: [] })
      expect(await app.service('messages').find(external(other, { paginate: false }))).toEqual([])
      // Limited and skipped as the adapter would
      expect(await app.service('messages').find(external(other, { query: { $limit: '100', $skip: '20' } })))
        .toEqual({ total: 0, limit: 50, skip: 20, data: [] })
      expect(await app.service('messages').find(external(other, { query: { $limit: 5 } })))
        .toEqual({ total: 0, limit: 5, skip: 0, data: [] })
    })

    it('checks a single item', async () => {
      expect(await messages.get('m1', await as('member'))).toMatchObject({ _id: 'm1', title: 'First' })
      await expect(messages.get('m2', await as('member'))).rejects.toMatchObject({ name: 'Forbidden' })
      await expect(messages.patch('m1', { title: 'Patched' }, await as('member'))).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await messages.patch('m1', { title: 'Patched' }, await as('manager'))).toMatchObject({ title: 'Patched' })
      await expect(messages.remove('m1', await as('manager'))).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await messages.remove('m1', await as('owner'))).toMatchObject({ _id: 'm1' })
    })

    it('lets get run as requested once the whole item is checked', async () => {
      const getSpy = vi.spyOn(messages, '_get')
      expect(await messages.get('m1', await as('member', { query: { $select: ['title'] } }))).toEqual({ _id: 'm1', title: 'First' })
      // Checked on the whole item, then fetched as requested
      expect(getSpy).toHaveBeenCalledTimes(2)
      await expect(messages.get('m1', await as('member', { query: { title: 'Other' } }))).rejects.toMatchObject({ name: 'NotFound' })
    })

    it('restricts multiple removals to the allowed items', async () => {
      expect(ids(await messages.remove(null, await as('owner')))).toEqual(['m1'])
      expect(ids(await messages.find())).toEqual(['m2', 'm3'])
      await expect(messages.remove(null, await as('member'))).rejects.toMatchObject({ name: 'Forbidden' })
    })

    it('does not patch several items under conditions', async () => {
      await expect(messages.patch(null, { title: 'Patched' }, await as('manager'))).rejects.toMatchObject({ name: 'MethodNotAllowed' })
      expect((await messages.get('m1')).title).toBe('First')
    })

    it('can be forced on an internal call, once', async () => {
      const user = await users.get('member')
      expect(ids(await messages.find({ user, checkAuthorization: true }))).toEqual(['m1'])
      expect(captured).not.toHaveProperty('checkAuthorization')
      expect(await messages.find(external(user, { checkAuthorization: false }))).toHaveLength(3)
    })

    it('skips calls without target', async () => {
      const { app } = await createApp({
        hooks: { before: { all: [resolveAuthorization(), authorize({ target: context => context.path === 'messages' ? null : { path: context.path, subjectType: context.path } })] } }
      })
      await createData(app)
      expect(await app.service('messages').find(external())).toHaveLength(3)
      const data = { scope: 'authorizations', permissions: 'member', subjects: 'other', subjectsService: 'users', resource: 'm1', resourcesService: 'messages' }
      await expect(app.service('authorizations').create(data, external())).rejects.toMatchObject({ name: 'Forbidden' })
    })

    it('resolves the actor through the given function', async () => {
      // e.g. a stateless token carrying its permissions
      const getActor = context => context.params.authentication?.payload
      const { app } = await createApp({ hooks: { before: { all: [resolveAuthorization(), authorize({ getActor })] } } })
      await createData(app)
      const payload = { _id: 'key', authorizations: [entry('member', 'm3')] }
      expect(ids(await app.service('messages').find(external(undefined, { authentication: { payload } })))).toEqual(['m3'])
    })

    it('checks every call made with the same params', async () => {
      const params = await as('member')
      expect(await messages.get('m1', params)).toMatchObject({ _id: 'm1' })
      await expect(messages.get('m2', params)).rejects.toMatchObject({ name: 'Forbidden' })
    })
  })

  describe('conditions on data and attributes', () => {
    async function createAppWith (hook, target) {
      const { app } = await createApp({
        authorization: createAuthorizationWith(hook),
        hooks: { before: { all: [resolveAuthorization(), authorize(target ? { target } : {})] } }
      })
      app.use('tasks', {
        async create (data) { return data },
        async archive (data) { return data }
      }, { methods: ['create', 'archive'] })
      return app
    }

    it('checks created items against the conditions', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'tasks')
        can(['create', 'archive'], 'tasks', { owner: actor._id })
      })
      const tasks = app.service('tasks')
      const params = external({ _id: 'me' })
      expect(await tasks.create({ owner: 'me' }, params)).toEqual({ owner: 'me' })
      await expect(tasks.create({ owner: 'you' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      await expect(tasks.create([{ owner: 'me' }, { owner: 'you' }], params)).rejects.toMatchObject({ name: 'Forbidden' })
      // A custom method is checked against its data, a missing one never satisfying the conditions
      expect(await tasks.archive({ owner: 'me' }, params)).toEqual({ owner: 'me' })
      await expect(tasks.archive(undefined, params)).rejects.toMatchObject({ name: 'Forbidden' })
    })

    it('does not let the query weaken a cannot rule', async () => {
      const app = await createAppWith((actor, { can, cannot }) => {
        can('service', 'messages')
        can('read', 'messages')
        cannot('read', 'messages', { secret: true })
      })
      const messages = app.service('messages')
      await messages.create([{ _id: 'm1', secret: true }, { _id: 'm2' }])
      const query = { $and: [{ $nor: [{ secret: true, title: 'none' }] }] }
      expect(ids(await messages.find(external({ _id: 'me' }, { query })))).toEqual(['m2'])
    })

    it('takes the attributes of the target into account', async () => {
      const target = context => ({ path: context.path, subjectType: context.path, attributes: { context: 'organization' } })
      const allowed = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can('read', 'messages', { context: 'organization' })
      }, target)
      const denied = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can('read', 'messages', { context: 'other' })
      }, target)
      for (const app of [allowed, denied]) await app.service('messages').create([{ _id: 'm1' }, { _id: 'm2' }])
      expect(await allowed.service('messages').find(external({ _id: 'me' }))).toHaveLength(2)
      expect(await allowed.service('messages').get('m1', external({ _id: 'me' }))).toMatchObject({ _id: 'm1' })
      // A rule for another context grants nothing, rather than every item
      expect(await denied.service('messages').find(external({ _id: 'me' }))).toEqual([])
      await expect(denied.service('messages').get('m1', external({ _id: 'me' }))).rejects.toMatchObject({ name: 'Forbidden' })
    })

    it('checks the item as written by patch and update', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can(['read', 'update'], 'messages', { owner: actor._id })
      })
      const messages = app.service('messages')
      await messages.create({ _id: 'm1', owner: 'me', title: 'First' })
      const params = external({ _id: 'me' })
      expect(await messages.patch('m1', { title: 'Patched' }, params)).toMatchObject({ title: 'Patched' })
      // The item cannot be given away
      await expect(messages.patch('m1', { owner: 'other' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      await expect(messages.update('m1', { owner: 'other', title: 'Updated' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await messages.update('m1', { _id: 'm1', owner: 'me', title: 'Updated' }, params)).toMatchObject({ title: 'Updated' })
      expect(await messages.get('m1')).toEqual({ _id: 'm1', owner: 'me', title: 'Updated' })
    })

    it('does not authorize patch or update data it cannot evaluate', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can(['read', 'update'], 'messages', { 'owner.id': actor._id })
      })
      const messages = app.service('messages')
      await messages.create({ _id: 'm1', owner: { id: 'me' } })
      const params = external({ _id: 'me' })
      for (const data of [{ 'owner.id': 'other' }, { $set: { owner: { id: 'other' } } }, { $unset: { owner: 1 } }]) {
        await expect(messages.patch('m1', data, params), JSON.stringify(data)).rejects.toMatchObject({ name: 'BadRequest' })
      }
      await expect(messages.update('m1', { 'owner.id': 'other' }, params)).rejects.toMatchObject({ name: 'BadRequest' })
      expect(await messages.get('m1')).toEqual({ _id: 'm1', owner: { id: 'me' } })
    })

    it('checks the fields written', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can('create', 'messages', ['title', 'owner'], { owner: actor._id })
        can('update', 'messages', ['title'], { owner: actor._id })
      })
      const messages = app.service('messages')
      const params = external({ _id: 'me' })
      await messages.create({ _id: 'm1', owner: 'me', title: 'First' }, params)
      await expect(messages.create({ _id: 'm2', owner: 'me', status: 'draft' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await messages.patch('m1', { _id: 'm1', title: 'Patched' }, params)).toMatchObject({ title: 'Patched' })
      await expect(messages.patch('m1', { status: 'published' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      await expect(messages.update('m1', { owner: 'me', title: 'Updated', status: 'published' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
    })

    it('checks the fields removed by update', async () => {
      const updateWith = async fields => {
        const app = await createAppWith((actor, { can }) => {
          can('service', 'messages')
          can('update', 'messages', fields, { owner: actor._id })
        })
        await app.service('messages').create({ _id: 'm1', owner: 'me', title: 'First', status: 'draft' })
        return app.service('messages').update('m1', { owner: 'me', title: 'Updated' }, external({ _id: 'me' }))
      }
      // The status would be removed
      await expect(updateWith(['owner', 'title'])).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await updateWith(['owner', 'title', 'status'])).toEqual({ _id: 'm1', owner: 'me', title: 'Updated' })
    })

    it('does not let patch or update modify the id', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can('update', 'messages')
      })
      const messages = app.service('messages')
      await messages.create([{ _id: 'm1', title: 'First' }, { _id: 'm2', title: 'Second' }])
      const params = external({ _id: 'me' })
      await expect(messages.patch('m1', { _id: 'm3' }, params)).rejects.toMatchObject({ name: 'BadRequest' })
      await expect(messages.update('m1', { _id: 'm3', title: 'Updated' }, params)).rejects.toMatchObject({ name: 'BadRequest' })
      // Not even to the same value with several items, though allowed whatever the items
      await expect(messages.patch(null, { _id: 'm1' }, params)).rejects.toMatchObject({ name: 'BadRequest' })
      expect(ids(await messages.find())).toEqual(['m1', 'm2'])
      // The id of the item itself may be given
      expect(await messages.patch('m1', { _id: 'm1', title: 'Patched' }, params)).toEqual({ _id: 'm1', title: 'Patched' })
      expect(await messages.update('m2', { _id: 'm2', title: 'Updated' }, params)).toEqual({ _id: 'm2', title: 'Updated' })
    })

    it('only applies field restrictions to writes', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can('read', 'messages', ['title'])
      })
      await app.service('messages').create({ _id: 'm1', title: 'First', secret: 'Secret' })
      // Read results are not projected: protecting sensitive fields on reads is up to the application
      expect(await app.service('messages').get('m1', external({ _id: 'me' }))).toEqual({ _id: 'm1', title: 'First', secret: 'Secret' })
    })

    it('checks a nested field as a whole', async () => {
      const patchProfile = async fields => {
        const app = await createAppWith((actor, { can }) => {
          can('service', 'messages')
          can('update', 'messages', fields)
        })
        await app.service('messages').create({ _id: 'm1', profile: { name: 'Name', role: 'member' } })
        return app.service('messages').patch('m1', { profile: { name: 'Other', role: 'owner' } }, external({ _id: 'me' }))
      }
      // A rule on some subfields does not grant the whole field
      await expect(patchProfile(['profile.name'])).rejects.toMatchObject({ name: 'Forbidden' })
      await patchProfile(['profile.*'])
      await patchProfile(['profile'])
    })

    it('patches several items when allowed whatever the items', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'messages')
        can('update', 'messages', ['title'])
      })
      const messages = app.service('messages')
      await messages.create([{ _id: 'm1' }, { _id: 'm2' }])
      const params = external({ _id: 'me' })
      expect(ids(await messages.patch(null, { title: 'Patched' }, params))).toEqual(['m1', 'm2'])
      await expect(messages.patch(null, { status: 'published' }, params)).rejects.toMatchObject({ name: 'MethodNotAllowed' })
    })

    it('requires an unconditional access without item to check', async () => {
      const notesWith = async define => {
        const app = await createAppWith((actor, { can, cannot }) => {
          can('service', 'notes')
          define(actor, { can, cannot })
        })
        // A service without get
        app.use('notes', {
          async update (id, data) { return { _id: id, ...data } },
          async patch (id, data) { return { _id: id, ...data } },
          async remove (id) { return { _id: id } }
        })
        return app.service('notes')
      }
      const params = external({ _id: 'me' })
      for (const define of [
        (actor, { can }) => can(['update', 'remove'], 'notes', { owner: actor._id }),
        // Matches an empty object, though not every note
        (actor, { can }) => can(['update', 'remove'], 'notes', { secret: { $exists: false } }),
        (actor, { can, cannot }) => { can(['update', 'remove'], 'notes'); cannot(['update', 'remove'], 'notes', { locked: true }) }
      ]) {
        const notes = await notesWith(define)
        await expect(notes.remove('n1', params)).rejects.toMatchObject({ name: 'Forbidden' })
        await expect(notes.patch('n1', { title: 'Patched' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      }
      const notes = await notesWith((actor, { can }) => {
        can('remove', 'notes')
        can('update', 'notes', ['title'])
      })
      expect(await notes.remove('n1', params)).toEqual({ _id: 'n1' })
      expect(await notes.patch('n1', { title: 'Patched' }, params)).toEqual({ _id: 'n1', title: 'Patched' })
      await expect(notes.patch('n1', { status: 'published' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      // Replacing a note it cannot see would remove fields it cannot check, even allowed whatever the notes
      const openNotes = await notesWith((actor, { can }) => can('update', 'notes'))
      await expect(openNotes.update('n1', { title: 'Updated' }, params)).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await openNotes.patch('n1', { title: 'Patched' }, params)).toEqual({ _id: 'n1', title: 'Patched' })
    })

    it('requires an unconditional access for a custom method without data', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'tasks')
        can('archive', 'tasks', { secret: { $exists: false } })
      })
      await expect(app.service('tasks').archive(undefined, external({ _id: 'me' }))).rejects.toMatchObject({ name: 'Forbidden' })
      expect(await app.service('tasks').archive({ title: 'Task' }, external({ _id: 'me' }))).toEqual({ title: 'Task' })
    })

    it('grants access to a service through any of its paths', async () => {
      const target = context => ({ path: [context.path, `*/${context.path}`], subjectType: context.path })
      const app = await createAppWith((actor, { can }) => {
        can('service', '*/messages')
        can('read', 'messages')
      }, target)
      expect(await app.service('messages').find(external({ _id: 'me' }))).toEqual([])
    })
  })

  describe('authorization services', () => {
    let app, users, authorizations

    beforeEach(async () => {
      ({ app } = await createApp({ hooks: { before: { all: [resolveAuthorization(), authorize()] } } }))
      await createData(app)
      users = app.service('users')
      authorizations = app.service('authorizations')
    })

    const as = async (id, params = {}) => external(await users.get(id), params)
    const data = { scope: 'authorizations', subjectsService: 'users', resourcesService: 'messages', resource: 'm1' }
    const query = subjects => ({ scope: 'authorizations', subjectsService: 'users', resourcesService: 'messages', subjects })

    // An engine with the given rules and a member role
    async function createAppWith (hook, serviceOptions) {
      const authorization = createAuthorizationWith(hook)
      authorization.roles.register('member', {})
      const { app } = await createApp({ authorization, serviceOptions, hooks: { before: { all: [resolveAuthorization(), authorize()] } } })
      await createData(app)
      return app
    }

    it('must run after resolveAuthorization', async () => {
      const { app } = await createApp({ hooks: { before: { all: [authorize(), resolveAuthorization()] } } })
      await createData(app)
      const owner = await app.service('users').get('owner')
      await expect(app.service('authorizations').remove('m1', external(owner, { query: query('member') })))
        .rejects.toThrow('authorize must run after resolveAuthorization')
      // Internal calls are not checked
      await app.service('authorizations').remove('m1', { query: query('member') })
    })

    it('checks the rules of create against the role granted', async () => {
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'other' }, await as('member')))
        .rejects.toMatchObject({ name: 'Forbidden' })
      await expect(authorizations.create({ ...data, permissions: 'owner', subjects: 'other' }, await as('manager')))
        .rejects.toMatchObject({ name: 'Forbidden' })
      await authorizations.create({ ...data, permissions: 'manager', subjects: 'other' }, await as('manager'))
      expect((await users.get('other')).authorizations).toEqual([expect.objectContaining(entry('manager', 'm1'))])
    })

    it('checks the rules of remove against the role removed', async () => {
      // No rule for a member
      await expect(authorizations.remove('m1', await as('member', { query: query('manager') }))).rejects.toMatchObject({ name: 'Forbidden' })
      // A manager removes up to the manager role
      await expect(authorizations.remove('m1', await as('manager', { query: query('owner') }))).rejects.toMatchObject({ name: 'Forbidden' })
      await authorizations.remove('m1', await as('manager', { query: query('member') }))
      expect((await users.get('member')).authorizations).toEqual([])
      // An owner removes any role
      await authorizations.remove('m1', await as('owner', { query: query('manager') }))
      expect((await users.get('manager')).authorizations).toEqual([entry('member', 'm2')])
    })

    it('checks every subject before any write', async () => {
      await expect(authorizations.remove('m1', await as('manager', { query: query(['member', 'owner']) })))
        .rejects.toMatchObject({ name: 'Forbidden' })
      expect((await users.get('member')).authorizations).toEqual([entry('member', 'm1')])
    })

    it('checks each subject on its own', async () => {
      // A subject may leave a resource, but not remove others with it
      const app = await createAppWith((actor, { can }) => {
        can('service', 'authorizations')
        can('remove', 'authorizations', { subjects: actor?._id })
      })
      const remove = async (id, subjects) => app.service('authorizations').remove('m1', external(await app.service('users').get(id), { query: query(subjects) }))
      await expect(remove('manager', ['manager', 'owner'])).rejects.toMatchObject({ name: 'Forbidden' })
      await remove('member', 'member')
      expect((await app.service('users').get('member')).authorizations).toEqual([])
    })

    it('checks the services as designated, the scope and the resource', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'authorizations')
        can('create', 'authorizations', { scope: 'authorizations', subjectsService: 'users', resourcesService: 'messages', resource: 'm1' })
      }, { scopes: ['authorizations', 'groups'] })
      app.use('notes', new MemoryService({ id: '_id' }))
      app.use('people', new MemoryService({ id: '_id' }))
      await app.service('notes').create({ _id: 'm1' })
      await app.service('people').create({ _id: 'other' })
      const params = external(await app.service('users').get('owner'))
      const create = changes => app.service('authorizations').create({ ...data, permissions: 'member', subjects: 'other', ...changes }, params)
      for (const changes of [{ resourcesService: 'notes' }, { subjectsService: 'people' }, { scope: 'groups' }, { resource: 'm2' }]) {
        await expect(create(changes), JSON.stringify(changes)).rejects.toMatchObject({ name: 'Forbidden' })
      }
      await create({})
      expect((await app.service('users').get('other')).authorizations).toHaveLength(1)
    })

    it('checks services given as instances by the server as if they were designated by name', async () => {
      const app = await createAppWith((actor, { can }) => {
        can('service', 'authorizations')
        can('create', 'authorizations', { subjectsService: 'users', resourcesService: 'messages' })
      })
      app.use('notes', new MemoryService({ id: '_id' }))
      await app.service('notes').create({ _id: 'm1' })
      const owner = await app.service('users').get('owner')
      const request = { scope: 'authorizations', permissions: 'member', subjects: 'other', resource: 'm1' }
      const create = resourcesService => app.service('authorizations').create(request, external(owner, { subjectsService: app.service('users'), resourcesService }))
      await expect(create(app.service('notes'))).rejects.toMatchObject({ name: 'Forbidden' })
      await create(app.service('messages'))
      expect((await app.service('users').get('other')).authorizations).toHaveLength(1)
    })

    it('refuses services the rules cannot designate', async () => {
      // Not registered by app.use, a service has no path for the rules
      const resourcesService = new MemoryService({ id: '_id' })
      await resourcesService.create({ _id: 'm1' })
      const request = { scope: 'authorizations', permissions: 'member', subjects: 'other', subjectsService: 'users', resource: 'm1' }
      await expect(authorizations.create(request, await as('owner', { resourcesService }))).rejects.toMatchObject({ name: 'Forbidden' })
      expect((await users.get('other')).authorizations).toBeUndefined()
    })

    it('evaluates the rules with the engine of the authorization service called', async () => {
      // Its own engine lets anyone grant, whatever the engine of the authorizations service
      const authorization = createAuthorizationWith((actor, { can }) => {
        can('service', 'open-authorizations')
        can('create', 'open-authorizations')
      })
      authorization.roles.register('member', {})
      app.use('open-authorizations', new AuthorizationService({ authorization, scopes: ['authorizations'] }))
      await app.service('open-authorizations').create({ ...data, permissions: 'member', subjects: 'other' }, await as('member'))
      expect((await users.get('other')).authorizations).toHaveLength(1)
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'other' }, await as('member')))
        .rejects.toMatchObject({ name: 'Forbidden' })
    })

    it('hides from external callers whether a resource or a subject exists', async () => {
      const params = await as('owner')
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'other', resource: 'unknown' }, params))
        .rejects.toMatchObject({ name: 'Forbidden' })
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'unknown' }, params))
        .rejects.toMatchObject({ name: 'Forbidden' })
      // Internal calls keep the NotFound error
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'other', resource: 'unknown' }))
        .rejects.toMatchObject({ name: 'NotFound' })
    })

    it('can be forced on an internal call', async () => {
      const member = await users.get('member')
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'other' }, { user: member, checkAuthorization: true }))
        .rejects.toMatchObject({ name: 'Forbidden' })
    })

    // The request is then marked as authorized without evaluating the rules, the server having decided so
    it('lets the server skip the check of an external call', async () => {
      await authorizations.create({ ...data, permissions: 'owner', subjects: 'other' }, await as('member', { checkAuthorization: false }))
      expect((await users.get('other')).authorizations[0].permissions).toBe('owner')
    })

    it('lets the server exclude the authorization service from the checks', async () => {
      const target = context => context.path === 'authorizations' ? null : { path: context.path, subjectType: context.path }
      const { app } = await createApp({ hooks: { before: { all: [resolveAuthorization(), authorize({ target })] } } })
      await createData(app)
      const member = await app.service('users').get('member')
      await app.service('authorizations').create({ ...data, permissions: 'owner', subjects: 'other' }, external(member))
      expect((await app.service('users').get('other')).authorizations[0].permissions).toBe('owner')
    })
  })

  describe('authorization flow', () => {
    let app, users, messages, authorizations

    beforeEach(async () => {
      ({ app } = await createApp({ hooks: { before: { all: [resolveAuthorization(), authorize()] } } }))
      await createData(app)
      users = app.service('users')
      messages = app.service('messages')
      authorizations = app.service('authorizations')
    })

    const as = async id => external(await users.get(id))
    const data = { scope: 'authorizations', subjectsService: 'users', resourcesService: 'messages', resource: 'm1' }

    it('grants and revokes permissions', async () => {
      await expect(messages.patch('m1', { title: 'Patched' }, await as('other'))).rejects.toMatchObject({ name: 'Forbidden' })
      // A member cannot manage the authorizations on the resource
      await expect(authorizations.create({ ...data, permissions: 'member', subjects: 'other' }, await as('member')))
        .rejects.toMatchObject({ name: 'Forbidden' })
      await authorizations.create({ ...data, permissions: 'manager', subjects: 'other' }, await as('owner'))
      expect(await messages.patch('m1', { title: 'Patched' }, await as('other'))).toMatchObject({ title: 'Patched' })
      // The new manager cannot take over the owner, as the rules only let a manager grant up to the manager role
      await expect(authorizations.create({ ...data, permissions: 'owner', subjects: 'other' }, await as('other')))
        .rejects.toMatchObject({ name: 'Forbidden' })
      await authorizations.remove('m1', { ...await as('owner'), query: { ...data, subjects: 'other' } })
      await expect(messages.get('m1', await as('other'))).rejects.toMatchObject({ name: 'Forbidden' })
    })
  })
})
