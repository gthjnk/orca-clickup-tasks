// T3. The only file that calls fetch (injected). Worker-only.
import { PluginError } from '../shared/errors'
import type { Clock } from '../worker/ports'
import { parseErrorBody } from './mapper'

export type FetchLike = (url: string, init?: {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>

export interface ClickUpHttpOptions {
  token: string
  fetch: FetchLike
  /** Default https://api.clickup.com/api/v2 */
  baseUrl?: string
  /** Default 20 000 ms per request. */
  timeoutMs?: number
  clock?: Clock
  /** Maximum retries for safe GET requests. Default 2. */
  maxRetries?: number
}

export interface ClickUpHttp {
  /**
   * Sends `Authorization: <token>` (no "Bearer"), JSON body when given, query params encoded
   * (array values as repeated `key[]=v`). Parses JSON. Errors → PluginError:
   *   body.ECODE starting "OAUTH_" (any status) or a GET 401 → 'auth_invalid'
   *   429 → 'rate_limited', retryAfterMs from X-RateLimit-Reset (epoch seconds) minus now, min 1000
   *   non-GET only: ECODE ACCESS_*, 403, or 401 without OAUTH_* → 'forbidden' (a refused write
   *     must not log the person out)
   *   404, or ECODE ITEM_015, or a GET ACCESS_* → 'not_found'
   *   5xx, network error, timeout → 'clickup_unavailable'
   *   other 4xx → 'invalid_input' with ClickUp's `err` text
   */
  request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options?: { query?: Record<string, string | number | boolean | readonly (string | number)[] | undefined>; body?: unknown }
  ): Promise<T>
}

const DEFAULT_BASE_URL = 'https://api.clickup.com/api/v2'
const DEFAULT_TIMEOUT_MS = 20_000
const MIN_RETRY_MS = 1000


function responseRetryAfter(reset: string | null, retryAfter: string | null, now: number): number | null {
  if (retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter.trim())) return Math.max(0, Number(retryAfter) * 1000)
  if (retryAfter) {
    const date = Date.parse(retryAfter)
    if (Number.isFinite(date)) return Math.max(0, date - now)
  }
  const seconds = Number(reset)
  return reset && Number.isFinite(seconds) ? Math.max(0, seconds * 1000 - now) : null
}

function buildQuery(query: NonNullable<Parameters<ClickUpHttp['request']>[2]>['query']): string {
  if (!query) return ''
  const parts: string[] = []
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (typeof value === 'object') {
      for (const item of value) parts.push(`${key}[]=${encodeURIComponent(String(item))}`)
    } else {
      parts.push(`${key}=${encodeURIComponent(String(value))}`)
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

export function createClickUpHttp(options: ClickUpHttpOptions): ClickUpHttp {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const clock: Clock = options.clock ?? Date.now
  const maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 2))
  const wait = async (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    opts?: Parameters<ClickUpHttp['request']>[2],
    attempt = 0
  ): Promise<T> {
    const url = `${baseUrl}${path}${buildQuery(opts?.query)}`
    const headers: Record<string, string> = { Authorization: options.token }
    const controller = new AbortController()
    const init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal } = {
      method,
      headers,
      signal: controller.signal
    }
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(opts.body)
    }

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    let status: number
    let text: string
    let resetHeader: string | null = null
    let retryAfterHeader: string | null = null
    try {
      const response = await options.fetch(url, init)
      status = response.status
      resetHeader = response.headers.get('X-RateLimit-Reset')
      retryAfterHeader = response.headers.get('Retry-After')
      text = await response.text()
    } catch (error) {
      if (method === 'GET' && attempt < maxRetries) {
        await wait(Math.min(4000, 100 * 2 ** attempt + Math.floor(Math.random() * 100)))
        return request<T>(method, path, opts, attempt + 1)
      }
      const reason = timedOut
        ? `ClickUp did not answer within ${timeoutMs} ms`
        : `Could not reach ClickUp: ${error instanceof Error ? error.message : String(error)}`
      throw new PluginError('clickup_unavailable', reason)
    } finally {
      clearTimeout(timer)
    }

    if (status >= 200 && status < 300) {
      if (text.trim() === '') return undefined as T
      try {
        return JSON.parse(text) as T
      } catch {
        throw new PluginError('clickup_unavailable', 'ClickUp returned a response that is not JSON')
      }
    }

    if (method === 'GET' && (status === 429 || status >= 500) && attempt < maxRetries) {
      const retryAfter = responseRetryAfter(resetHeader, retryAfterHeader, clock())
      // A server supplied delay is authoritative. Only the locally generated backoff is bounded.
      const fallback = Math.min(4000, 100 * 2 ** attempt + Math.floor(Math.random() * 100))
      await wait(retryAfter ?? fallback)
      return request<T>(method, path, opts, attempt + 1)
    }
    const body = parseErrorBody(text)
    const ecode = body.ecode ?? ''
    const detail = body.err ?? `HTTP ${status}`
    if (ecode.startsWith('OAUTH_') || (status === 401 && method === 'GET')) {
      throw new PluginError('auth_invalid', detail)
    }
    if (status === 429) {
      const serverWait = responseRetryAfter(resetHeader, retryAfterHeader, clock())
      throw new PluginError('rate_limited', 'ClickUp rate limit reached', Math.max(MIN_RETRY_MS, Math.ceil(serverWait ?? 0)))
    }
    if (method !== 'GET' && (status === 401 || status === 403 || ecode.startsWith('ACCESS_'))) {
      throw new PluginError('forbidden', detail)
    }
    if (status === 404 || ecode === 'ITEM_015' || ecode.startsWith('ACCESS_')) {
      throw new PluginError('not_found', detail)
    }
    if (status >= 500) {
      throw new PluginError('clickup_unavailable', `ClickUp error ${status}: ${detail}`)
    }
    throw new PluginError('invalid_input', detail)
  }

  return { request }
}
