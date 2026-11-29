---
title: invalidateAbilities
---

# invalidate-abilities

## invalidateAbilities

### Signature

```js
invalidateAbilities(options = {})
```

### Description

Creates an after hook that invalidates cached abilities for the items in `context.result`. It accepts 
a single item or an array and reads the `data` array of a paginated `find` result. It skips non-object 
values.

Use this hook when a service changes subject properties that contribute to ability computation. 
Register it where the result still contains the fields required by the engine's cache key. The hook 
invalidates entries in the configured engine for the returned items. If a change affects other actors 
or changes the cache key itself, the application must invalidate those additional keys. See 
[common-authorization](https://kalisio.github.io/common-ekosystem/packages/common-authorization/runtime/authorization.html) for cache configuration.

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `options.service` | string | no | Registered path of the service holding the authorization engine. Defaults to `authorizations`. |

### Returns

| Type | Description |
|------|-------------|
| `function` | A synchronous after hook that returns the Feathers hook context. |

### Examples

```js
import { invalidateAbilities } from '@kalisio/feathers-authorization'

app.service('users').hooks({
  after: {
    patch: [invalidateAbilities()]
  }
})
```
