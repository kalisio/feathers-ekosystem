import _ from 'lodash'
import http from 'node:http'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { feathers } from '@feathersjs/feathers'
import {
  resolveReferences, appendQueryParameter, sendOpenApiRequest, createOpenApiCommands, createOpenApiRegistry, registerOpenApiCommandsService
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
      if (url.pathname === '/api/collections/missing/items') {
        response.writeHead(404, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ name: 'NotFound', message: 'Cannot find collection missing' }))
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
    await new Promise(resolve => stub.server.close(resolve))
  })

  beforeEach(() => {
    stub.requests = []
  })

  it('resolves references and serializes query parameters', () => {
    const recursiveDefinition = { components: { schemas: { node: { type: 'object', properties: { child: { $ref: '#/components/schemas/node' } } } } } }
    expect(resolveReferences(recursiveDefinition, { $ref: '#/components/schemas/node' }).properties.child).toEqual({ $ref: '#/components/schemas/node' })
    const searchParams = new URLSearchParams()
    appendQueryParameter(searchParams, { name: 'bbox', explode: false }, [1, 2, 3, 4])
    appendQueryParameter(searchParams, { name: 'id' }, ['a', 'b'])
    appendQueryParameter(searchParams, { name: 'properties', explode: true }, { status: 'active' })
    appendQueryParameter(searchParams, { name: 'limit' }, 10)
    appendQueryParameter(searchParams, { name: 'none' }, undefined)
    expect(searchParams.toString()).toBe('bbox=1%2C2%2C3%2C4&id=a&id=b&status=active&limit=10')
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
  })

  it('executes operations with the caller token', async () => {
    const app = feathers()
    const service = registerOpenApiCommandsService(app, definition, { path: 'api/commands', url: apiUrl })
    expect(_.map(await service.find(), 'name')).toEqual(['getLandingPage', 'getFeatures', 'searchFeatures', 'deleteCollectionsCollectionIdItems'])
    const params = { authentication: { strategy: 'jwt', accessToken: 'caller-token' } }
    const result = await service.create({
      name: 'getFeatures',
      arguments: { collectionId: 'hubeau stations', limit: 2, bbox: [-5.14, 41.33, 9.56, 51.09], properties: { status: 'active' } }
    }, params)
    expect(result).toEqual({ name: 'getFeatures', result: { path: '/api/collections/hubeau%20stations/items' } })
    let request = _.last(stub.requests)
    expect(request.method).toBe('GET')
    expect(Object.fromEntries(request.url.searchParams)).toEqual({ limit: '2', bbox: '-5.14,41.33,9.56,51.09', status: 'active' })
    expect(request.headers.authorization).toBe('Bearer caller-token')
    const filter = { op: 'gt', args: [{ property: 'temperature' }, 20] }
    await service.create({ name: 'searchFeatures', arguments: { collectionId: 'layer', body: filter } }, params)
    request = _.last(stub.requests)
    expect(request.method).toBe('POST')
    expect(request.body).toEqual(filter)
    await expect(service.create({ name: 'getFeatures', arguments: { limit: 0 } }, params)).rejects.toThrow(/^Invalid input for command getFeatures/)
    await expect(service.create({ name: 'getFeatures', arguments: { collectionId: 'missing' } }, params)).rejects.toMatchObject({ name: 'NotFound', message: 'Cannot find collection missing' })
    await expect(service.create({ name: 'getLandingPage' }, params)).rejects.toMatchObject({ name: 'Unavailable', message: 'Unavailable' })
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
})
