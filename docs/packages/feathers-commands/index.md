---
title: feathers-commands
description: Describe, expose and execute commands, eg as MCP tools, with FeathersJS
---

# feathers-commands

*Describe, expose and execute commands, eg as MCP tools, with FeathersJS.*

## Overview

A **command** is a named operation an agent or another application can run, described by data:

```js
{
  name: 'listLayers',               // letters, digits and underscores only, also used in tool names
  description: 'List the layers of the catalog',
  effects: 'read',                  // read, write or destructive
  target: 'server',                 // server, or client to run in the browser of the user
  inputSchema: { type: 'object', properties: { type: { type: 'string' } } },
  execute: async (input, { app, params, descriptor }) => {}
}
```

The package is split in three entry points:

| Entry point | Contents |
|---|---|
| `@kalisio/feathers-commands` | `defineCommand`, `createCommandRegistry`, `validateCommandInput`, `serializeCommand`, `toToolDefinition`, `fromToolName` |
| `@kalisio/feathers-commands/server` | `registerCommandsService`, `publishCommandsService`, `getUserChannelName` |
| `@kalisio/feathers-commands/client` | `listenClientCommands`, `serializeResult` |

The following diagram shows how a command is executed when called by a remote application such as the MCP hub:

```mermaid
flowchart LR
  hub["MCP hub<br/>tools/list → find<br/>tools/call → create<br/>forwards user token"]

  subgraph server["App server · commands service"]
    direction TB
    hooks["1. app hooks<br/>authenticate + own permissions"]
    validate["2. validate input<br/>JSON schema (Ajv), defaults applied"]
    executeServer["3a. target: server<br/>execute(input, { app, params })"]
    sendClient["3b. target: client<br/>send to user, wait for patch (timeout)"]
    registry[("registry of descriptors<br/>{ name, effects, target, inputSchema }")]
    hooks --> validate
    validate --> executeServer
    validate --> sendClient
    registry -.- validate
  end

  browser["User browser<br/>listenClientCommands()<br/>validates, executes"]

  hub -- "create (via feathers-distributed)" --> hooks
  executeServer -- "{ name, result }" --> hub
  sendClient -- "command event → users/#lt;id#gt;" --> browser
  browser -- "patch(id, result | error)" --> sendClient
```

The application's own hooks check access, the service validates the input, then runs the command on the server or hands it to the browser of the calling user and resolves when that browser patches the result back.

## Exposing commands from an application

```js
import { createCommandRegistry } from '@kalisio/feathers-commands'
import { registerCommandsService } from '@kalisio/feathers-commands/server'

const registry = createCommandRegistry(descriptors)
// timeout is the delay to wait for the outcome of client commands
registerCommandsService(app, { registry, path: 'api/commands', timeout: 30000 })
// Permissions are left to the application, eg its own authentication and authorisation hooks
app.service('api/commands').hooks({ before: { create: [authorise] } })
```

- `find()` lists the commands as data, optionally filtered by `effects` or `target`, `get(name)` describes one.
- `create({ name, arguments })` validates the input then executes the command. The result is `{ name, result }`.
- `patch(id, { result } | { error })` sends back the outcome of a client command, see below.

The commands service is a regular Feathers service, it can be exposed over REST or websockets and distributed with [feathers-distributed](../feathers-distributed/) so that remote applications, such as the Kalisio MCP hub, list and execute the commands. Its events are not distributed.

## Commands of an OpenAPI definition

The operations of an API described by an [OpenAPI](https://www.openapis.org/) definition can be exposed as commands executed by HTTP requests to the API:

```js
import { registerOpenApiCommandsService, sendOpenApiRequest } from '@kalisio/feathers-commands/server'

const definition = await sendOpenApiRequest({ url: 'https://api.kalisio.com/kfs' }, { path: '/definition' }, accessToken)
registerOpenApiCommandsService(app, definition, {
  path: 'kfs/commands',
  url: 'https://api.kalisio.com/kfs',
  // IDs of the operations to include and/or exclude, all of them by default
  include: ['getFeatures', 'getFeature', 'searchFeatures'],
  exclude: ['searchFeatures'],
  // Forward the access token of the caller as bearer token, true by default
  forwardToken: true,
  // Added to every request, eg a service token instead of the caller one
  query: {},
  headers: {},
  // Delay to wait for the response of the API in milliseconds, 30s by default, 0 to wait indefinitely
  timeout: 30000
})
```

- Each operation becomes a command named after its operation ID, its effects follow the HTTP method: `GET` read, `DELETE` destructive, others write.
- The input of a command is made of the parameters of the operation, plus a `body` for a JSON request body, internal references being resolved.
- Query parameters use the form style, eg `bbox=1,2,3,4` for an array with `explode: false`, and HTTP errors are mapped to Feathers errors, eg 404 to `NotFound`, with the message of the response, eg `message` for Feathers services or `detail` for FastAPI services. A request the API does not respond to within the timeout fails with a `Timeout` error.
- `createOpenApiCommands(definition, options)` and `createOpenApiRegistry(definition, options)` only create the command descriptors or the registry.

## Client commands

Commands whose target is `client` run in the browser of the caller, eg to show a layer on its map:

1. `create()` emits a `command` event `{ id, userId, name, arguments }` to the `users/<userId>` channel, the caller being `params.user`,
2. in the browser, `listenClientCommands(api.service('api/commands'), { descriptors, execute })` runs only the declared client commands, validates their input, then sends back the outcome with `patch(id, { result } | { error })`,
3. `create()` resolves with the first outcome, or fails after the timeout.

Only the user a command was sent to can send back its outcome. The application must join the connections of each user to its `users/<userId>` channel and allow users to `patch` the commands service.

The service publishes all its events itself, whatever the app publishers: `command` to its target user, others such as `created` to the calling user only, so that commands and results never reach other users. Pending client commands are kept in memory, so with several instances of the application the outcome must reach the instance that sent the command, eg with sticky sessions.

### Target client

A user might run the application in several browser windows, while an AI agent should drive a single one. With the `clients` option of the commands service, client commands only go to the **target client** of the user:

```js
import { registerCommandsService, registerCommandClientsService } from '@kalisio/feathers-commands/server'

const clientsService = registerCommandClientsService(app) // command-clients service, not to be distributed
registerCommandsService(app, { registry, clients: clientsService })
```

Each browser window registers its real-time connection with an ID it generates, kept in the session storage so that a reloaded window keeps it:

```js
import { createCommandClient } from '@kalisio/feathers-commands/client'

const commandClient = createCommandClient(api.service('api/command-clients'), {
  storage: window.sessionStorage,
  onTargetChanged: (isTarget) => { /* eg update a button */ }
})
// Register again whenever the connection is authenticated, eg on reconnection
api.on('login', () => commandClient.register())
// Eg when the user clicks a button
await commandClient.makeTarget()
```

- A newly registered window becomes the target, a window registering again keeps its state, eg after a reconnection.
- `makeTarget()` makes a window the target, the windows of the user are notified with a `target` event `{ userId, id }`.
- When the target disconnects or logs out, the most recently registered or targeted window of the user becomes the target.
- A command fails immediately with an `Unavailable` error when no window of the user is registered, instead of waiting for the timeout.
- An ID already registered by another connection, eg a duplicated browser tab having the same session storage, is rejected with a `Conflict` error and the window generates a new one.

::: warning
When the client services are declared with their custom events, eg `app.use('api/command-clients', socketClient.service('api/command-clients'), { events })`, the standard events must be listed as well, eg `events: ['created', 'updated', 'patched', 'removed', 'target']`. Otherwise the client emits the standard events itself after a call, eg `patched` after `makeTarget()`, and the socket client sends them to the server with the hook context, which cannot be serialized: the call fails with a `Maximum call stack size exceeded` error although the server processed it. The same applies to the `command` event of the commands service.
:::

The command clients service only gives access to the windows of the calling user and requires a real-time connection. As it keeps the connections in memory, it must not be distributed and the connections of a user must reach the same instance of the application.
