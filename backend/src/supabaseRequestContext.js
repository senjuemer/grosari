const contextKey = Symbol('supabaseRequestContext')

export function setSupabaseRequestContext(request, accessToken) {
  if (!request || typeof accessToken !== 'string' || !accessToken) throw new TypeError('A verified access token is required.')
  Object.defineProperty(request, contextKey, {
    value: Object.freeze({ accessToken }),
    enumerable: false,
    configurable: true,
    writable: false,
  })
}

export function getSupabaseRequestContext(request) {
  return request?.[contextKey] || null
}

export function clearSupabaseRequestContext(request) {
  if (request && Object.prototype.hasOwnProperty.call(request, contextKey)) delete request[contextKey]
}
