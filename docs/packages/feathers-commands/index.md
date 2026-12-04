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
  headers: {}
})
```

- Each operation becomes a command named after its operation ID, its effects follow the HTTP method: `GET` read, `DELETE` destructive, others write.
- The input of a command is made of the parameters of the operation, plus a `body` for a JSON request body, internal references being resolved.
- Query parameters use the form style, eg `bbox=1,2,3,4` for an array with `explode: false`, and HTTP errors are mapped to Feathers errors, eg 404 to `NotFound`, with the message of the response, eg `message` for Feathers services or `detail` for FastAPI services.
- `createOpenApiCommands(definition, options)` and `createOpenApiRegistry(definition, options)` only create the command descriptors or the registry.

## Client commands

Commands whose target is `client` run in the browser of the caller, eg to show a layer on its map:

1. `create()` emits a `command` event `{ id, userId, name, arguments }` to the `users/<userId>` channel, the caller being `params.user`,
2. in the browser, `listenClientCommands(api.service('api/commands'), { descriptors, execute })` runs only the declared client commands, validates their input, then sends back the outcome with `patch(id, { result } | { error })`,
3. `create()` resolves with the first outcome, or fails after the timeout.

Only the user a command was sent to can send back its outcome. The application must join the connections of each user to its `users/<userId>` channel and allow users to `patch` the commands service.

The service publishes all its events itself, whatever the app publishers: `command` to its target user, others such as `created` to the calling user only, so that commands and results never reach other users. Pending client commands are kept in memory, so with several instances of the application the outcome must reach the instance that sent the command, eg with sticky sessions.
