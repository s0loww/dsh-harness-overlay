/** Keep the native Host/Origin checks and the credential verifier on both APIs. */
export function nativeRequestRejection(connection, request) {
  if (!connection) return 503
  if (typeof connection.requestRejection === 'function') return connection.requestRejection(request)
  if (typeof connection.admit !== 'function') return 503
  const scheme = request.socket?.encrypted === true ? 'https' : 'http'
  let url
  try { url = new URL(request.url, `${scheme}://${request.headers.host}`).href }
  catch { return 403 }
  const result = connection.admit({
    headers: request.headers,
    method: request.method,
    url,
    socket: request.socket,
  })
  return result?.peer && !result.peer.signal?.aborted ? undefined : result?.rejection ?? 403
}
