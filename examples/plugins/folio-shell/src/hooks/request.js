import { record } from '../requests.js'

// Times every API request Folio makes. It passes each request on unchanged.
export async function intercept(request, next) {
  const started = performance.now()
  try {
    const response = await next(request)
    record({ method: request.init.method ?? 'GET', path: request.path, status: response.status, ms: performance.now() - started })
    return response
  } catch (error) {
    record({ method: request.init.method ?? 'GET', path: request.path, status: 'failed', ms: performance.now() - started })
    throw error
  }
}
