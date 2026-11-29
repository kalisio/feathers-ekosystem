---
title: authorize
---

# authorize

## authorize

### Signature

```js
authorize(options = {})
```

### Description

Creates a before hook that checks calls against the actor's ability. A call with a top-level `params.provider` is checked by default. Internal calls are trusted by default. On checked calls the hook resolves the actor, obtains their ability from the authorization engine, and sets `params.ability`.

The actor must have the `service` action on at least one of the target paths. The hook then checks the Feathers method as an action on the target subject type. The application defines the rules and any action aliases in [common-authorization](https://kalisio.github.io/common-ekosystem/packages/common-authorization/runtime/authorization.html).

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `options.service` | string | no | Registered path of the authorization service holding the engine. Defaults to `authorizations`. Grant and revocation calls use the engine of the authorization service being called. |
| `options.target` | function | no | Synchronous `target(context)` callback. Returns a target object, or `null` or `undefined` to skip checks. Defaults to `{ path: context.path, subjectType: context.path }`. |
| `options.getActor` | function | no | `getActor(context)` callback returning the actor or a promise for the actor. Defaults to reading `context.params.user`. The engine receives the resolved value, including for anonymous calls. |

| Target property | Type | Required | Description |
|-----------------|------|----------|-------------|
| `path` | string or string[] | yes | A non-empty service path or a non-empty array of such paths. A service rule can allow any of them. |
| `subjectType` | string | yes | Non-empty subject type used for method rules. |
| `attributes` | object | no | Plain object of additional attributes used when evaluating rule conditions. |

### Returns

| Type | Description |
|------|-------------|
| `function` | An async before hook that resolves to the Feathers hook context. It rejects denied calls with `Forbidden`, except for the empty `find` and unsupported multi-item `patch` cases below. |

### Service methods

| Call | Check |
|------|-------|
| `find` and `remove` without an ID | Converts rules to a MongoDB-style filter and adds it to the caller's query with `$and`. If the actor has service access but can reach no items, `find` returns an empty array or an empty page according to the pagination settings. `remove` rejects the call. |
| Calls with an ID | Fetches the whole record through an internal `get` without the caller's query, checks it, then leaves the requested query in place for the actual call. Errors from the lookup propagate. If no object is available to check, the hook requires unconditional access and rejects `update`. |
| `create` | Checks each submitted object and its supplied fields except the service ID field. |
| `patch` and `update` with an ID | Checks the existing record and written fields, then evaluates the resulting record against the method rules. A patch is evaluated as a shallow merge. An update is evaluated as a replacement and checks fields removed by that replacement as writes. |
| `patch` without an ID | Requires unconditional permission for the method and every written field. Conditional access results in `MethodNotAllowed`. |
| Custom methods without an ID | Checks each supplied object against the method rules without field checks. As with `create`, each non-object item, including omitted data, requires unconditional access. |

For `patch` and `update`, data must be a plain object with safe top-level keys. Dotted keys, database operators, and changes to the ID produce `BadRequest`. The ID field is `service.id` or `_id` by default. A write to a nested object is checked at the top-level field, so a rule on `profile.name` alone cannot authorize writing `profile`.

::: warning
Field restrictions apply to writes. Configure application resolvers or response hooks to protect sensitive fields on reads. Query-based checks require services to enforce the generated filters, including `$and` and any operators emitted by [permissions.toMongoQuery](https://kalisio.github.io/common-ekosystem/packages/common-authorization/utilities/permissions.html#tomongoquery). Keep later hooks and service implementations consistent with the checked query and data. The lookup and subsequent write are separate operations.
:::

### Authorization service methods

On authorization service calls, run [resolveAuthorization](./resolve-authorization.md) first. The method rules are evaluated for every resolved subject before the service writes anything.

| Rule property | Value |
|---------------|-------|
| `scope` | The configured scope selected for the operation. |
| `subjectsService`, `resourcesService` | Resolved service paths relative to the authorization service's parent path. A checked call is denied if either service has no such registered path. |
| `resource` | The resource's `_id`. |
| `subjects` | The individual subject's `_id`. |
| `permissions` | On `create`, the role being granted. On `remove`, the subject's currently stored role on that resource, or `undefined` when none is found. |

The requested role on `create` may replace an existing one. Grant rules evaluate the new role. Use application policy to protect existing grants when replacement requires an additional check.

### Trusted calls

Server code can set top-level `params.checkAuthorization` to `true` to check an internal call or to `false` to bypass checks. The hook consumes this parameter for the current call. A bypass via that parameter or a nullish target still marks a resolved grant or revocation as authorized. Keep the override, target selection, and actor resolution under server control.

### Examples

This rule lets a user revoke their own grant for a message. It limits the operation to the expected scope and services.

```js
authorization.registerHook('leave-message', (actor, { can }) => {
  if (!actor) return

  can('service', 'authorizations')
  can('remove', 'authorizations', {
    scope: 'authorizations',
    subjectsService: 'users',
    resourcesService: 'messages',
    subjects: actor._id
  })
})
```

An ordinary service can use a separate subject type and supply server-derived attributes to its item rules.

```js
import { authorize } from '@kalisio/feathers-authorization'

app.service('messages').hooks({
  before: {
    all: [authorize({
      target: context => ({
        path: context.path,
        subjectType: 'message',
        attributes: { teamId: context.params.teamId }
      })
    })]
  }
})
```
