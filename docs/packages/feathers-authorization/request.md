---
title: request
---

# request

## getAuthorizationRequest

### Signature

```js
getAuthorizationRequest(params)
```

### Description

Reads the request prepared by [resolveAuthorization](./hooks/resolve-authorization.md). Use the accessor in server hooks 
after resolution to inspect the resolved values the authorization service will use.

| Field | Description |
|-------|-------------|
| `method` | `create` or `remove`. |
| `scope` | The selected subject scope. |
| `subjectsService`, `resourcesService` | The resolved Feathers service instances. |
| `subjectsServicePath`, `resourcesServicePath` | Registered paths relative to the authorization service's parent path, or `undefined` for a service with no path in that namespace. |
| `resource`, `subjects` | The resolved resource document and array of subject documents. |
| `permissions`, `context` | On `create`, the registered role and the optional context returned by `getContext`. |
| `authorized` | Set to `true` when [authorize](./hooks/authorize.md) lets the request through, including a server-directed bypass. |

The request is stored on the original params object under a private, non-enumerable symbol. It is omitted from serialized params and ordinary copies such as `{ ...params }`. The accessor returns the live request. Treat it as read-only because the service executes those same resolved values.

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `params` | object | no | The original Feathers call parameters. |

### Returns

| Type | Description |
|------|-------------|
| `object \| undefined` | The resolved request, or `undefined` when the given params do not hold one. |

### Examples

```js
import { getAuthorizationRequest } from '@kalisio/feathers-authorization'

function inspectGrant (context) {
  const request = getAuthorizationRequest(context.params)
  if (request?.method === 'create') {
    console.log(request.scope, request.resource._id)
  }
  return context
}
```
