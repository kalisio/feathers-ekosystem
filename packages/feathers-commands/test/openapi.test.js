import _ from 'lodash'
import http from 'node:http'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { feathers } from '@feathersjs/feathers'
import {
  sendOpenApiRequest, createOpenApiCommands, createOpenApiRegistry, registerOpenApiCommandsService
} from '@kalisio/feathers-commands/server'

const definition = {
  openapi: '3.0.0',
  paths: {
    '/': { get: { operationId: 'getLandingPage', summary: 'Landing page' } },
    '/collections/{collectionId}/items': {
      parameters: [],
      get: {
        operationId: 'getFeatures',
        summary: 'Features',
        description: 'of a collection',
        parameters: [
          { $ref: '#/components/parameters/collectionId' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'bbox', in: 'query', description: 'Bounding box', explode: false, schema: { type: 'array', items: { type: 'number' } } },
          { name: 'id', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
          { name: 'properties', in: 'query', explode: true, schema: { type: 'object' } }
        ]
      },
      post: {
        operationId: 'search-features',
        parameters: [{ $ref: '#/components/parameters/collectionId' }],
        requestBody: { description: 'Filter', required: true, content: { 'application/json': { schema: { type: 'object' } } } }
      },
      delete: { parameters: [{ $ref: '#/components/parameters/collectionId' }] }
    }
  },
  components: {
    parameters: {
      collectionId: { name: 'collectionId', in: 'path', required: true, schema: { type: 'string' } }
    }
  }
}

// Stub of an API recording the requests it receives
function createApiStub () {
  const stub = { requests: [] }
  stub.server = http.createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const url = new URL(request.url, 'http://localhost')
      stub.requests.push({ method: request.method, url, headers: request.headers, body: body ? JSON.parse(body) : undefined })
      // Never responds
      if (url.pathname === '/api/slow') return
      if (url.pathname === '/api/collections/missing/items') {
        response.writeHead(404, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ name: 'NotFound', message: 'Cannot find collection missing' }))
      }
      // Errors of FastAPI services
      if (url.pathname === '/api/collections/fastapi/items') {
        const details = {
          missing: { error_code: 'DATASET_NOT_FOUND', message: 'Dataset missing not found.' },
          internal: 'An internal error occurred',
          invalid: [{ loc: ['query', 'limit'], msg: 'Input should be a valid integer' }, { msg: 'Field required' }]
        }
        response.writeHead(400, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ detail: details[url.searchParams.get('id')] }))
      }
      if (url.pathname === '/api/') {
        response.writeHead(503)
        return response.end('Unavailable')
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ path: url.pathname }))
    })
  })
  return stub
}

describe('openapi', () => {
  let stub, apiUrl

  beforeAll(async () => {
    stub = createApiStub()
    await new Promise(resolve => stub.server.listen(0, resolve))
    apiUrl = `http://localhost:${stub.server.address().port}/api/`
  })

  afterAll(async () => {
    // Requests never responded to keep their connection open
    stub.server.closeAllConnections()
    await new Promise(resolve => stub.server.close(resolve))
  })

  beforeEach(() => {
    stub.requests = []
  })

  it('creates commands from the operations of a definition', () => {
    const commands = _.keyBy(createOpenApiCommands(definition), 'name')
    expect(_.keys(commands)).toEqual(['getLandingPage', 'getFeatures', 'searchFeatures', 'deleteCollectionsCollectionIdItems'])
    expect(commands.getLandingPage).toMatchObject({ description: 'Landing page', effects: 'read', inputSchema: { type: 'object' } })
    expect(commands.getFeatures.description).toBe('Features. of a collection')
    expect(commands.getFeatures.inputSchema).toMatchObject({
      required: ['collectionId'],
      properties: { collectionId: { type: 'string' }, bbox: { type: 'array', description: 'Bounding box' } }
    })
    expect(commands.searchFeatures).toMatchObject({ effects: 'write', inputSchema: { required: ['collectionId', 'body'], properties: { body: { description: 'Filter' } } } })
    expect(commands.deleteCollectionsCollectionIdItems).toMatchObject({ effects: 'destructive', description: 'DELETE /collections/{collectionId}/items' })
    expect(_.map(createOpenApiCommands(definition, { include: ['getFeatures', 'unknown'] }), 'name')).toEqual(['getFeatures'])
    expect(_.map(createOpenApiCommands(definition, { exclude: ['searchFeatures', 'deleteCollectionsCollectionIdItems'] }), 'name')).toEqual(['getLandingPage', 'getFeatures'])
    expect(_.map(createOpenApiCommands(definition, { include: ['getFeatures', 'searchFeatures'], exclude: ['searchFeatures'] }), 'name')).toEqual(['getFeatures'])
    expect(createOpenApiRegistry({}).list()).toEqual([])
    // Recursive references are kept as is as they cannot be inlined
    const recursiveDefinition = {
      paths: { '/nodes': { post: { operationId: 'createNode', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/node' } } } } } } },
      components: { schemas: { node: { type: 'object', properties: { child: { $ref: '#/components/schemas/node' } } } } }
    }
    expect(createOpenApiCommands(recursiveDefinition)[0].inputSchema.properties.body.properties.child).toEqual({ $ref: '#/components/schemas/node' })
  })

  it('executes operations with the caller token', async () => {
    const app = feathers()
    const service = registerOpenApiCommandsService(app, definition, { path: 'api/commands', url: apiUrl })
    expect(_.map(await service.find(), 'name')).toEqual(['getLandingPage', 'getFeatures', 'searchFeatures', 'deleteCollectionsCollectionIdItems'])
    const params = { authentication: { strategy: 'jwt', accessToken: 'caller-token' } }
    const result = await service.create({
      name: 'getFeatures',
      arguments: { collectionId: 'hubeau stations', limit: 2, bbox: [-5.14, 41.33, 9.56, 51.09], id: ['a', 'b'], properties: { status: 'active' } }
    }, params)
    expect(result).toEqual({ name: 'getFeatures', result: { path: '/api/collections/hubeau%20stations/items' } })
    let request = _.last(stub.requests)
    expect(request.method).toBe('GET')
    // Query parameters use the form style
    expect(request.url.search).toBe('?limit=2&bbox=-5.14%2C41.33%2C9.56%2C51.09&id=a&id=b&status=active')
    expect(request.headers.authorization).toBe('Bearer caller-token')
    const filter = { op: 'gt', args: [{ property: 'temperature' }, 20] }
    await service.create({ name: 'searchFeatures', arguments: { collectionId: 'layer', body: filter } }, params)
    request = _.last(stub.requests)
    expect(request.method).toBe('POST')
    expect(request.body).toEqual(filter)
    await expect(service.create({ name: 'getFeatures', arguments: { limit: 0 } }, params)).rejects.toThrow(/^Invalid input for command getFeatures/)
    await expect(service.create({ name: 'getFeatures', arguments: { collectionId: 'missing' } }, params)).rejects.toMatchObject({ name: 'NotFound', message: 'Cannot find collection missing' })
    await expect(service.create({ name: 'getLandingPage' }, params)).rejects.toMatchObject({ name: 'Unavailable', message: 'Unavailable' })
    const getFastApiError = (id) => service.create({ name: 'getFeatures', arguments: { collectionId: 'fastapi', id: [id] } }, params)
    await expect(getFastApiError('missing')).rejects.toMatchObject({ name: 'BadRequest', message: 'Dataset missing not found.' })
    await expect(getFastApiError('internal')).rejects.toMatchObject({ message: 'An internal error occurred' })
    await expect(getFastApiError('invalid')).rejects.toMatchObject({ message: 'query.limit: Input should be a valid integer, Field required' })
  })

  it('uses a service token', async () => {
    await sendOpenApiRequest({ url: apiUrl, forwardToken: false, query: { jwt: 'service-token' } }, { path: 'collections' }, 'caller-token')
    expect(_.last(stub.requests).url.searchParams.get('jwt')).toBe('service-token')
    expect(_.last(stub.requests).headers.authorization).toBeUndefined()
    await sendOpenApiRequest({ url: apiUrl, forwardToken: false, headers: { Authorization: 'Bearer service-token' } }, { path: 'collections' }, 'caller-token')
    expect(_.last(stub.requests).headers.authorization).toBe('Bearer service-token')
    await sendOpenApiRequest({ url: apiUrl }, { path: 'collections' })
    expect(_.last(stub.requests).headers.authorization).toBeUndefined()
  })

  it('fails when the API does not respond in time', async () => {
    const request = sendOpenApiRequest({ url: apiUrl, timeout: 100, query: { jwt: 'service-token' } }, { path: '/slow' })
    await expect(request).rejects.toMatchObject({ name: 'Timeout', message: `No response from ${new URL(apiUrl).origin}/api/slow in 100ms` })
    const app = feathers()
    const service = registerOpenApiCommandsService(app, { paths: { '/slow': { get: { operationId: 'getSlow' } } } }, { path: 'api/commands', url: apiUrl, timeout: 100 })
    await expect(service.create({ name: 'getSlow' })).rejects.toMatchObject({ name: 'Timeout' })
  })
})
