---
title: service
---

# service

## AuthorizationService

### Signature

```js
new AuthorizationService(options = {})
```

### Description

Stores permissions on subject documents. A scope such as `authorizations` is a top-level array on each subject. 
Feathers calls `setup(app, path)` when setting up the service. The service records `app`, `path`, and the 
parent of the mount path as `basePath` for resolving service names.

The constructor rejects unknown options and copies the scope names into the service's `scopes` set. Use 
[resolveAuthorization](./hooks/resolve-authorization.md) on every grant or revocation and run [authorize](./hooks/authorize.md) after it 
for external calls. The methods require a resolved request for the same method and an authorization marker 
for calls with a provider.

::: warning

Protect scope fields from direct writes on the subjects service. A direct write bypasses the grant and revocation 
rules. Configure response filtering on the authorization service if callers must see only part of the returned 
subject documents.

:::

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `options.authorization` | Authorization | yes | The [authorization engine](https://kalisio.github.io/common-ekosystem/packages/common-authorization/runtime/authorization.html) used for roles, ability checks on this service, and cache invalidation. |
| `options.scopes` | string[] | yes | A non-empty array of unique, safe top-level property names matching `^[a-zA-Z_][a-zA-Z0-9_]*$`. Names with special meaning on objects, such as `__proto__` and `toString`, are rejected. |
| `options.getContext` | function | no | Synchronous `getContext(resourcesService)` callback. Returns a non-empty string or `undefined`. Defaults to a function returning `undefined`. |

### Returns

| Type | Description |
|------|-------------|
| `AuthorizationService` | The service instance to register with Feathers. |

## create

### Signature

```js
create(data, params = {})
```

### Description

Grants a registered role to each resolved subject for the resource. The first grant stores a shallow 
copy of the resource with `permissions` set to the role. A subsequent grant preserves the existing 
entry's other fields and replaces its role. In both cases, `getContext` determines the stored 
`context`. A return value of `undefined` omits the field.

For each subject, the service patches only the selected scope and invalidates that subject's cached 
ability after a successful patch. The patch is an internal call carrying `params.user`. A missing scope 
starts as an empty array. A scope with a non-array value causes an error.

Multiple subject writes run concurrently. If a write fails, other subject writes may still succeed. 
The service replaces each scope array using the resolved snapshot, so concurrent changes to the same 
subject and scope can overwrite one another.

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `data` | object | no | Grant input. Fields in `data` override `params.query`. See [resolveAuthorization](./hooks/resolve-authorization.md) for the input fields. |
| `params` | object | no | Feathers call parameters, including optional query input and server-provided values. |

### Returns

| Type | Description |
|------|-------------|
| `Promise<object[]>` | The patched subject documents in resolved subject order, including for a single subject. |

### Examples

```js
await app.service('authorizations').create({
  scope: 'authorizations',
  subjectsService: 'users',
  resourcesService: 'messages',
  subjects: ['user-1', 'user-2'],
  resource: 'message-1',
  permissions: 'member'
})
```

## remove

### Signature

```js
remove(id, params = {})
```

### Description

Revokes permissions by removing all entries matching the resource ID from the selected scope on 
each resolved subject. IDs are compared by their string representation, including numbers and BSON 
ObjectIds. Subjects with matching entries are patched and their abilities are invalidated as in 
[create](#create). The same scope validation and concurrent write limitations apply. If the resource 
has already been deleted, pass its document through trusted `params.resource` so the hook can 
resolve the revocation.

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `id` | string, number, ObjectId | yes | Resource ID. The server can supply a resource document through [resolveAuthorization](./hooks/resolve-authorization.md). |
| `params` | object | no | Feathers call parameters. The request reads `scope`, `subjectsService`, `resourcesService`, and `subjects` from `params.query`. |

### Returns

| Type | Description |
|------|-------------|
| `Promise<object[]>` | The subjects in resolved order. A subject with no matching entry is returned as loaded, without a patch or cache invalidation. |

### Examples

```js
await app.service('authorizations').remove('message-1', {
  query: {
    scope: 'authorizations',
    subjectsService: 'users',
    resourcesService: 'messages',
    subjects: 'user-1'
  }
})
```
