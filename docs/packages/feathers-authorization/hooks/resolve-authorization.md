---
title: resolveAuthorization
---

# resolveAuthorization

## resolveAuthorization

### Signature

```js
resolveAuthorization()
```

### Description

Creates a before hook for `create` and `remove` on an [AuthorizationService](../service.md). 
It leaves other calls alone. Register it after authentication and before [authorize](./authorize.md)
 and any application hooks that inspect the resolved request.

For `create`, the hook merges `params.query` with `context.data`, giving data precedence. 
For `remove`, it reads `params.query` and takes the resource ID from `context.id`. It resolves the 
services and documents and stores the resulting request for the current call. 
See [getAuthorizationRequest](../request.md) for the resolved fields.

### Parameters

The factory takes no arguments. The returned hook accepts a Feathers hook context and reads the 
following request fields.

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `scope` | string | yes | One of the scopes configured on the authorization service. |
| `permissions` | string | on create | Name of a role registered with the authorization service's engine. |
| `subjectsService` | string | yes | Relative path to the service holding the subjects. |
| `resourcesService` | string | yes | Relative path to the service holding the resources. |
| `subjects` | ID or ID[] | externally | One ID or a non-empty array of IDs. Equivalent IDs are deduplicated. A trusted internal call can omit the field to fetch all subjects with an empty query and pagination disabled. |
| `resource` | ID | on create | The resource ID. For `remove`, use the method's ID argument. |

IDs may be non-empty strings, numbers, or BSON ObjectIds. Service names resolve below the authorization 
service's parent path. From `api/authorizations`, `team/users` resolves to `api/team/users`. Absolute paths, 
empty path segments, and traversal segments are rejected. Both services must provide `get`. The subjects 
service must also support `patch` for writes and `find` when resolving all subjects.

::: warning
Reserve top-level `params.subjects`, `params.resource`, `params.subjectsService`, and `params.resourcesService` 
for trusted server code. These values override the corresponding request fields. The server can supply an array 
of subject documents, a resource document, and service instances. Each supplied document must have a valid `_id`. 
The hook consumes these top-level parameters after successful resolution.
:::

Lookups run internally with `params.user`. A missing document reported as a 404 becomes `Forbidden` for an external 
call. Invalid request input raises `BadRequest`. The hook resolves and validates the request without granting 
permission to execute it.

### Returns

| Type | Description |
|------|-------------|
| `function` | An async hook that resolves to the Feathers hook context. |

### Examples

```js
import { authorize, resolveAuthorization } from '@kalisio/feathers-authorization'

app.service('authorizations').hooks({
  before: {
    all: [resolveAuthorization(), authorize()]
  }
})
```
