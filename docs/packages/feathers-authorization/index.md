---
title: feathers-authorization
description: Authorization services and hooks for FeathersJS applications
---

# feathers-authorization

_Authorization services and hooks for FeathersJS applications_

## Overview

`@kalisio/feathers-authorization` integrates [common-authorization](https://kalisio.github.io/common-ekosystem/packages/common-authorization/) with FeathersJS. It uses application-defined abilities to control access to services and records. Its authorization service grants and revokes roles on resources by storing permissions on subject documents.

- [service](./service.md) manages grants and revocations.
- [resolveAuthorization](./hooks/resolve-authorization.md) resolves the subjects and resource of an authorization request.
- [authorize](./hooks/authorize.md) checks calls against the actor's ability.
- [invalidateAbilities](./hooks/invalidate-abilities.md) invalidates cached abilities after changes to subjects.
- [getAuthorizationRequest](./request.md) gives server hooks access to the resolved request.

## Installation

Install with your preferred package manager:

::: code-group

```bash [pnpm]
pnpm add @kalisio/feathers-authorization
```

```bash [npm]
npm install @kalisio/feathers-authorization
```

```bash [yarn]
yarn add @kalisio/feathers-authorization
```

:::


## Usage

Register the authorization service with an application-configured `Authorization` instance. Run authentication before `resolveAuthorization()` and `authorize()` so they can use the authenticated actor. In this example, `authenticateRequest` is the application's authentication hook and `authorization` holds its roles and rules.

```js
import { AuthorizationService, authorize, resolveAuthorization } from '@kalisio/feathers-authorization'

app.use('authorizations', new AuthorizationService({
  authorization,
  scopes: ['authorizations']
}), {
  methods: ['create', 'remove']
})

app.hooks({
  before: {
    all: [authenticateRequest, resolveAuthorization(), authorize()]
  }
})
```

See [common-authorization](https://kalisio.github.io/common-ekosystem/packages/common-authorization/runtime/authorization.html) for defining rules and configuring the ability cache. See [authorize](./hooks/authorize.md) for the service and item rules Feathers calls require.
