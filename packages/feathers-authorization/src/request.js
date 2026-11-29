// Private and not enumerable: the request is neither serialized, e.g. by feathers-sync, nor copied with the params
const REQUEST = Symbol('authorization-request')

export function setAuthorizationRequest (params, request) {
  Object.defineProperty(params, REQUEST, { value: request, enumerable: false, configurable: true })
}

// The authorization request resolved for a call, if any
export function getAuthorizationRequest (params) {
  return params?.[REQUEST]
}
