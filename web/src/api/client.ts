import axios, { type AxiosAdapter } from 'axios'
import type { ApiOperations, ErrorResponse } from '../generated/api-types'

type Operation = ApiOperations[keyof ApiOperations]
type Get = Extract<Operation, { method: 'GET' }>
type Write = Exclude<Operation, Get>
const nonIdempotentPosts = new Set(['/admin/users', '/admin/roles', '/admin/menus', '/me/change-password'])
type Result<T> = T extends { data: infer Data } ? Data : T
type PathArgs<Path> = Path extends `${string}{${infer Param}}${infer Rest}`
  ? Record<Param, string> & PathArgs<Rest>
  : object
type WithPath<Path> = Path extends `${string}{${string}}${string}` ? { pathParams: PathArgs<Path> } : object
type Options<Path, T> = Path extends `${string}{${string}}${string}` ? [T & WithPath<Path>] : [T?]

interface RequestOptions {
  onUploadProgress?: (progress: { loaded: number; total?: number }) => void
  signal?: AbortSignal
  params?: Record<string, string | number | boolean | undefined>
  pathParams?: Record<string, string>
  authenticated?: boolean
}

interface ReadOptions extends RequestOptions {
  retry?: boolean
}

interface WriteOptions extends RequestOptions {
  operation?: Readonly<{ key: string }>
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly traceId?: string,
    readonly data?: ErrorResponse['data'],
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (axios.isAxiosError<Partial<ErrorResponse>>(error)) {
    const status = error.response?.status ?? 0
    const body = error.response?.data
    return new ApiError(
      status, typeof body?.code === 'string' ? body.code : status ? 'HTTP_ERROR' : 'NETWORK_ERROR',
      typeof body?.message === 'string' ? body.message : status ? '请求处理失败' : '网络连接失败，请稍后重试',
      typeof body?.traceId === 'string' ? body.traceId : undefined,
      body?.data,
    )
  }
  return new ApiError(0, 'CLIENT_ERROR', '请求处理失败')
}

function requestPath(template: string, params?: Record<string, string>) {
  return template.replace(/\{([^{}]+)\}/g, (_match, key: string) => {
    const value = params?.[key]
    if (!value || value === '.' || value === '..') throw new ApiError(0, 'INVALID_PATH', '请求缺少有效的资源编号')
    return encodeURIComponent(value)
  })
}

function csrfCookie() {
  if (typeof document === 'undefined') return undefined
  return document.cookie.match(/(?:^|;\s*)__Host-pet_csrf=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1]
}

export function createWriteOperation() {
  return Object.freeze({ key: globalThis.crypto.randomUUID() })
}

export function createApiClient({
  adapter,
  readCsrf = csrfCookie,
}: { adapter?: AxiosAdapter; readCsrf?: () => string | undefined } = {}) {
  const http = axios.create({ baseURL: '/api/v1', withCredentials: true, timeout: 15_000, adapter })
  let accessToken: string | undefined
  let sessionRevision = 0
  let refreshing: Promise<boolean> | undefined
  const expiredListeners = new Set<() => void>()

  async function send<Envelope>(method: string, path: string, body: unknown, options: RequestOptions, headers = {}) {
    try {
      const { data } = await http.request<Envelope>({
        method,
        url: requestPath(path, options.pathParams),
        params: options.params,
        data: body,
        headers,
        onUploadProgress: options.onUploadProgress,
        signal: options.signal,
      })
      if (!data || typeof data !== 'object' || !('code' in data) || data.code !== 'OK' || !('data' in data)) {
        throw new ApiError(502, 'INVALID_RESPONSE', '服务返回格式异常')
      }
      return data.data as Result<Envelope>
    } catch (error) {
      throw normalizeError(error)
    }
  }

  function clearSession() {
    accessToken = undefined
    sessionRevision++
    refreshing = undefined
  }

  function expireSession() {
    clearSession()
    expiredListeners.forEach(listener => listener())
  }

  function refresh() {
    if (refreshing) return refreshing
    const csrf = readCsrf()
    if (!csrf) {
      if (accessToken) expireSession()
      return Promise.resolve(false)
    }

    const revision = sessionRevision
    refreshing = send<ApiOperations['postAuthRefresh']['response']>(
      'POST', '/auth/refresh', undefined, {}, { 'X-CSRF-Token': csrf },
    ).then(result => {
      if (sessionRevision !== revision) return false
      accessToken = result.accessToken
      return true
    }).catch(() => {
      if (sessionRevision === revision) expireSession()
      return false
    }).finally(() => {
      if (sessionRevision === revision) refreshing = undefined
    })
    return refreshing
  }

  function bearer(token = accessToken) {
    return token ? { Authorization: `Bearer ${token}` } : {}
  }

  async function get<Path extends Get['path']>(
    path: Path,
    ...[options = {}]: Options<Path, ReadOptions>
  ) {
    type Envelope = Extract<Get, { path: Path }>['response']
    const token = accessToken
    const revision = sessionRevision
    const authenticated = options.authenticated !== false
    const request = () => send<Envelope>('GET', path, undefined, options, authenticated ? bearer() : {})
    try {
      return await request()
    } catch (error) {
      const failure = normalizeError(error)
      if (failure.status === 401 && authenticated && revision === sessionRevision) {
        if ((token !== accessToken || await refresh()) && revision === sessionRevision) {
          try {
            return await request()
          } catch (retryError) {
            const retryFailure = normalizeError(retryError)
            if (retryFailure.status === 401 && revision === sessionRevision) expireSession()
            throw retryFailure
          }
        }
      }
      if (options.retry && revision === sessionRevision
          && (failure.code === 'NETWORK_ERROR' || [502, 503, 504].includes(failure.status))) {
        return request()
      }
      throw failure
    }
  }

  async function write<Method extends Write['method'], Path extends Extract<Write, { method: Method }>['path']>(
    method: Method,
    path: Path,
    body: Extract<Write, { method: Method; path: Path }>['request'] extends never
      ? undefined : Extract<Write, { method: Method; path: Path }>['request'],
    ...[options = {}]: Options<Path, WriteOptions>
  ) {
    type Envelope = Extract<Write, { method: Method; path: Path }>['response']
    if (method === 'POST' && !path.startsWith('/auth/') && !nonIdempotentPosts.has(path) && !options.operation) {
      throw new ApiError(0, 'MISSING_OPERATION_KEY', '写入操作缺少幂等键')
    }
    const revision = sessionRevision
    const token = accessToken
    const headers = {
      ...(options.authenticated === false ? {} : bearer()),
      ...(options.operation ? { 'Idempotency-Key': options.operation.key } : {}),
    }
    try {
      return await send<Envelope>(method, path, body, options, headers)
    } catch (error) {
      const failure = normalizeError(error)
      if (failure.status === 401 && options.authenticated !== false && !path.startsWith('/auth/')
          && revision === sessionRevision && token === accessToken) await refresh()
      throw failure
    }
  }

  return {
    get,
    write,
    upload(file: File, purpose: ApiOperations['postFiles']['request']['purpose'], operation: Readonly<{ key: string }>,
      options: Pick<RequestOptions, 'onUploadProgress' | 'signal'> = {}) {
      const body = new FormData()
      body.append('file', file)
      body.append('purpose', purpose)
      return send<ApiOperations['postFiles']['response']>('POST', '/files', body, options, {
        ...bearer(), 'Idempotency-Key': operation.key,
      })
    },
    restoreSession: refresh,
    forgetSession: expireSession,
    onSessionExpired(listener: () => void) {
      expiredListeners.add(listener)
      return () => { expiredListeners.delete(listener) }
    },
    async login(body: ApiOperations['postAuthWebLogin']['request']) {
      await refreshing
      clearSession()
      const revision = sessionRevision
      const result = await send<ApiOperations['postAuthWebLogin']['response']>('POST', '/auth/web/login', body, {})
      if (sessionRevision === revision) accessToken = result.accessToken
      return result.user
    },
    async logout() {
      await refreshing
      const token = accessToken
      clearSession()
      if (!token) return
      const csrf = readCsrf()
      await send<ApiOperations['postAuthLogout']['response']>('POST', '/auth/logout', undefined, {}, {
        ...bearer(token),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      })
    },
  }
}

export const api = createApiClient()
