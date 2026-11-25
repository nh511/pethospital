import { AxiosError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { createApiClient, createWriteOperation } from '../src/api/client'

const csrf = 'c'.repeat(43)
const login = { username: 'doctor-fixture', password: 'fixture-password' }
const user = { id: '123', username: login.username, displayName: '测试医生', roles: ['DOCTOR'] }

function response(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  return { config, status, statusText: String(status), headers: {}, data }
}

function ok(config: InternalAxiosRequestConfig, data: unknown) {
  return response(config, 200, { code: 'OK', message: '成功', data, traceId: 'test-ok' })
}

function fail(config: InternalAxiosRequestConfig, status: number, code: string, message: string) {
  throw new AxiosError(message, 'ERR_BAD_REQUEST', config, undefined,
    response(config, status, { code, message, data: { version: 7 }, traceId: 'test-error' }))
}

function auth(config: InternalAxiosRequestConfig, accessToken: string) {
  return ok(config, { accessToken, expiresIn: 300, sessionId: '1', user })
}

function harness(handler: AxiosAdapter) {
  const adapter = vi.fn(handler)
  return { adapter, api: createApiClient({ adapter, readCsrf: () => csrf }) }
}

describe('M14-01 Web API', () => {
  it('unwraps the generated data and coalesces concurrent 401 responses into one refresh', async () => {
    const { api, adapter } = harness(async config => {
      if (config.url === '/auth/web/login') return auth(config, 'initial')
      if (config.url === '/auth/refresh') {
        expect(config.withCredentials).toBe(true)
        expect(config.headers.get('X-CSRF-Token')).toBe(csrf)
        expect(config.headers.has('Authorization')).toBe(false)
        expect(config.data).toBeUndefined()
        return auth(config, 'rotated')
      }
      expect(config.url).toBe('/me')
      if (config.headers.get('Authorization') === 'Bearer initial') {
        return fail(config, 401, 'UNAUTHENTICATED', '会话已过期')
      }
      expect(config.headers.get('Authorization')).toBe('Bearer rotated')
      return ok(config, user)
    })
    expect(await api.login(login)).toEqual(user)
    await expect(Promise.all([api.get('/me'), api.get('/me'), api.get('/me')])).resolves.toEqual([user, user, user])
    expect(adapter.mock.calls.filter(([request]) => request.url === '/auth/refresh')).toHaveLength(1)
    expect(adapter.mock.calls.filter(([request]) => request.url === '/me')).toHaveLength(6)
  })

  it('clears a failed session once and removes its bearer from later requests', async () => {
    const { api, adapter } = harness(async config => {
      if (config.url === '/auth/web/login') return auth(config, 'initial')
      if (config.url === '/auth/refresh') return fail(config, 403, 'CSRF_VALIDATION_FAILED', '凭证无效')
      if (config.url === '/hospital') return ok(config, { name: '测试医院' })
      return fail(config, 401, 'UNAUTHENTICATED', '请登录')
    })
    const expired = vi.fn()
    api.onSessionExpired(expired)
    await api.login(login)
    const results = await Promise.allSettled([api.get('/me'), api.get('/me')])
    expect(results).toMatchObject([
      { status: 'rejected', reason: { status: 401 } },
      { status: 'rejected', reason: { status: 401 } },
    ])
    expect(expired).toHaveBeenCalledTimes(1)
    expect(adapter.mock.calls.filter(([request]) => request.url === '/auth/refresh')).toHaveLength(1)
    expect((await api.get('/hospital', { authenticated: false })).name).toBe('测试医院')
    expect(adapter.mock.lastCall?.[0].headers.has('Authorization')).toBe(false)
  })

  it('restores the session from the Cookie and sends CSRF and bearer on logout', async () => {
    const { api, adapter } = harness(async config => {
      expect(config.headers.get('X-CSRF-Token')).toBe(csrf)
      if (config.url === '/auth/refresh') return auth(config, 'restored')
      expect(config.url).toBe('/auth/logout')
      expect(config.headers.get('Authorization')).toBe('Bearer restored')
      return ok(config, { loggedOut: true })
    })
    await expect(api.restoreSession()).resolves.toBe(true)
    await api.logout()
    await api.logout()
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('preserves forbidden and conflict details and reuses the key only on an explicit retry', async () => {
    const { api, adapter } = harness(async config => {
      if (config.url === '/me/menus') return fail(config, 403, 'FORBIDDEN', '当前账号无权访问')
      expect(config.url).toBe('/change-requests/request%20fixture/accept')
      expect(JSON.parse(config.data)).toEqual({ version: 6 })
      return fail(config, 409, 'VERSION_CONFLICT', '请重新读取改期申请')
    })
    await expect(api.get('/me/menus', { retry: true })).rejects.toMatchObject({
      status: 403, code: 'FORBIDDEN', message: '当前账号无权访问', traceId: 'test-error',
    })
    const operation = createWriteOperation()
    const submit = () => api.write('POST', '/change-requests/{changeRequestId}/accept', { version: 6 }, {
      operation, pathParams: { changeRequestId: 'request fixture' },
    })
    await expect(submit()).rejects.toMatchObject({
      status: 409, code: 'VERSION_CONFLICT', message: '请重新读取改期申请', data: { version: 7 },
    })
    expect(adapter).toHaveBeenCalledTimes(2)
    await expect(submit()).rejects.toMatchObject({ status: 409 })
    expect(adapter.mock.calls.slice(1).map(([config]) => config.headers.get('Idempotency-Key')))
      .toEqual([operation.key, operation.key])
    expect(createWriteOperation().key).not.toBe(operation.key)
  })

  it('retries only an opted-in transient GET and preserves write failures', async () => {
    const { api, adapter } = harness(async config => {
      if (config.url === '/hospital' && adapter.mock.calls.length === 2) return ok(config, { name: '测试医院' })
      throw new AxiosError('fixture network failure', 'ERR_NETWORK', config)
    })
    await expect(api.get('/hospital', { retry: true })).resolves.toEqual({ name: '测试医院' })
    await expect(api.get('/hospital')).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(api.write('POST', '/auth/web/login', login)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(adapter).toHaveBeenCalledTimes(4)
  })

  it('rejects a missing business operation key and a malformed envelope', async () => {
    const { api, adapter } = harness(async config => response(config, 200, { name: '无响应包装' }))
    await expect(api.write('POST', '/change-requests/{changeRequestId}/accept', { version: 6 }, {
      pathParams: { changeRequestId: '123' },
    })).rejects.toMatchObject({ code: 'MISSING_OPERATION_KEY' })
    expect(adapter).not.toHaveBeenCalled()
    await expect(api.get('/hospital')).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' })
  })

  it('shares authentication recovery between reads and writes without replaying the write', async () => {
    const { api, adapter } = harness(async config => {
      if (config.url === '/auth/web/login') return auth(config, 'initial')
      if (config.url === '/auth/refresh') return auth(config, 'rotated')
      if (config.headers.get('Authorization') === 'Bearer initial') {
        return fail(config, 401, 'UNAUTHENTICATED', '会话已过期')
      }
      expect(config.url).toBe('/me')
      expect(config.method).toBe('get')
      return ok(config, user)
    })
    await api.login(login)
    const operation = createWriteOperation()
    const [read, write] = await Promise.allSettled([
      api.get('/me'),
      api.write('POST', '/change-requests/{changeRequestId}/accept', { version: 1 }, {
        operation, pathParams: { changeRequestId: '123' },
      }),
    ])
    expect(read).toEqual({ status: 'fulfilled', value: user })
    expect(write).toMatchObject({ status: 'rejected', reason: { status: 401 } })
    expect(adapter.mock.calls.filter(([request]) => request.url === '/auth/refresh')).toHaveLength(1)
    expect(adapter.mock.calls.filter(([request]) => request.url?.endsWith('/accept'))).toHaveLength(1)
  })
})
