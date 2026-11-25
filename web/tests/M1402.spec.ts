import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client'
import { createSession } from '../src/session'
import { staffGuard, staffMenu, workspacePath } from '../src/staff-access'
import type { MenuView, UserSelfView } from '../src/generated/api-types'

const profile: UserSelfView = {
  id: '1', displayName: '测试医生', phoneMasked: null, avatarFileId: null, version: 0,
  roles: ['DOCTOR'], permissions: ['profile:view', 'doctor:appointments', 'admin:users:view'],
}
const menus: MenuView[] = [
  { id: '2', name: '预约', routePath: '/doctor/appointments', permissionCode: 'doctor:appointments', sortNo: 1, children: [] },
  { id: '3', name: '账号', routePath: '/admin/users', permissionCode: 'admin:users:view', sortNo: 2, children: [] },
  { id: '4', name: '无权限菜单', routePath: '/doctor/other', permissionCode: 'missing', sortNo: 3, children: [] },
]
const login = { username: 'staff-fixture', password: 'fixture-password' }

function fixture(restorable = false) {
  let data = { profile, menus }
  let expire = () => {}
  const get = vi.fn(async (path: string) => path === '/me' ? data.profile : data.menus)
  const client = {
    get: get as unknown as Parameters<typeof createSession>[0] extends infer Client
      ? NonNullable<Client>['get'] : never,
    login: vi.fn(async () => ({
      id: '1', username: 'staff-fixture', displayName: '测试医生', roles: ['ADMIN'],
    })),
    logout: vi.fn(async () => {}),
    onSessionExpired: (listener: () => void) => { expire = listener; return () => {} },
    restoreSession: vi.fn(async () => restorable),
  }
  return {
    client,
    session: createSession(client),
    get,
    setData: (nextProfile: UserSelfView, nextMenus: MenuView[]) => { data = { profile: nextProfile, menus: nextMenus } },
    expire: () => expire(),
  }
}

const route = (path: string, permission?: string) => ({ path, meta: { staff: true, permission } })

describe('M14-02 staff login and route authorization', () => {
  it('redirects a direct protected visit to login and uses only profile and menu permissions', async () => {
    const { session, get } = fixture()
    const guard = staffGuard(session)
    expect(await guard(route('/doctor/appointments'))).toEqual({ path: '/login', query: { next: '/doctor/appointments' } })
    await session.login(login)
    expect(get.mock.calls).toEqual([['/me'], ['/me/menus']])
    expect(workspacePath(session)).toBe('/doctor')
    expect(staffMenu(session)).toEqual([{ id: '2', name: '预约', path: '/doctor/appointments' }])
    expect(await guard(route('/doctor/appointments'))).toBe(true)
    expect(await guard(route('/admin/users'))).toBe('/forbidden')
    expect(await guard(route('/doctor/other'))).toBe('/forbidden')
    expect(await guard(route('/doctor/appointments', 'manage'))).toBe('/forbidden')
  })

  it('blocks a USER even if the login response claims a staff role', async () => {
    const { client, session, setData } = fixture()
    setData({ ...profile, roles: ['USER'] }, menus)
    await expect(session.login(login)).rejects.toMatchObject({ status: 403, code: 'STAFF_REQUIRED' })
    expect(client.logout).toHaveBeenCalledTimes(1)
    expect(session.state.profile).toBeNull()
  })

  it('restores once, switches allowed roles, and removes revoked permissions', async () => {
    const { client, session, setData, expire } = fixture(true)
    setData({ ...profile, roles: ['DOCTOR', 'ADMIN'] }, menus)
    const guard = staffGuard(session)
    await Promise.all([session.restore(), session.restore()])
    expect(client.restoreSession).toHaveBeenCalledTimes(1)
    expect(await guard(route('/admin/users'))).toBe(true)
    expect(workspacePath(session)).toBe('/admin')
    expect(staffMenu(session).map(item => item.path)).toEqual(['/admin/users'])
    setData({ ...profile, permissions: ['profile:view'] }, [])
    await session.reload()
    expect(workspacePath(session)).toBe('/doctor')
    expect(staffMenu(session)).toEqual([])
    expect(session.can('doctor:appointments')).toBe(false)
    expect(await guard(route('/admin/users'))).toBe('/forbidden')
    expire()
    expect(session.state.profile).toBeNull()
    expect(session.can('profile:view')).toBe(false)
  })

  it('propagates the server login denial with its request identifier', async () => {
    const { client, session, get } = fixture()
    client.login.mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', '仅后台账号可登录', 'login-denied'))
    await expect(session.login(login)).rejects.toMatchObject({ status: 403, traceId: 'login-denied' })
    expect(get).not.toHaveBeenCalled()
    expect(session.state.profile).toBeNull()
  })
})
