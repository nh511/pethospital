import { describe, expect, it, vi } from 'vitest'
import { api, createWriteOperation } from '../src/api/client'
import { adminUsers } from '../src/api/admin-users'
import { createSession } from '../src/session'
import { staffGuard } from '../src/staff-access'
import type { AdminUserView } from '../src/generated/api-types'

const record: AdminUserView = {
  id: '702', username: 'fixture-user', displayName: '测试账号', phoneMasked: '138****0000',
  avatarFileId: null, status: 'ACTIVE', roles: ['DOCTOR'], version: 2,
  createdAt: '2026-11-13T00:00:00Z', updatedAt: '2026-11-13T00:00:00Z',
}

describe('M14-03 account management', () => {
  it('requests paginated masked list and details and keeps editing permission separate', async () => {
    const get = vi.spyOn(api, 'get')
    const page = { items: [record], page: 2, pageSize: 20, total: 41 }
    get.mockImplementation(async (path) => {
      if (path === '/me') return {
        id: '1', roles: ['ADMIN'], permissions: ['admin:users:view'], displayName: '测试管理员',
        phoneMasked: null, avatarFileId: null, version: 0,
      } as never
      if (path === '/me/menus') return [] as never
      return (path === '/admin/users' ? page : record) as never
    })
    try {
      const session = createSession(api)
      await session.reload()
      expect(await staffGuard(session)({
        path: '/admin/users', meta: { staff: true, permission: 'admin:users:view' },
      })).toBe(true)
      expect(session.can('admin:users:manage')).toBe(false)
      expect(await adminUsers.list(2)).toEqual(page)
      expect(get).toHaveBeenCalledWith('/admin/users', { params: { page: 2, pageSize: 20 } })
      expect(await adminUsers.detail(record.id)).toMatchObject({ phoneMasked: '138****0000', version: 2 })
      expect(get).toHaveBeenCalledWith('/admin/users/{userId}', { pathParams: { userId: record.id } })
    } finally {
      get.mockRestore()
    }
  })

  it('sends secrets only in command bodies and keeps versions on edit and lifecycle requests', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValue(record as never)
    try {
      const create = { username: 'test-new', displayName: '新账号', initialPassword: 'fixture-only', roleCode: 'DOCTOR' as const }
      const edit = { displayName: '更正姓名', version: 2 }
      const operation = createWriteOperation()
      await adminUsers.create(create)
      await adminUsers.update(record.id, edit)
      await adminUsers.disable(record.id, 3, '按申请停用', operation)
      await adminUsers.enable(record.id, 4, operation)
      await adminUsers.resetPassword(record.id, 5, 'fixture-reset', '账号本人申请', operation)
      expect(write.mock.calls).toEqual([
        ['POST', '/admin/users', create],
        ['PATCH', '/admin/users/{userId}', edit, { pathParams: { userId: record.id } }],
        ['POST', '/admin/users/{userId}/disable', { version: 3, reason: '按申请停用' }, { pathParams: { userId: record.id }, operation }],
        ['POST', '/admin/users/{userId}/enable', { version: 4 }, { pathParams: { userId: record.id }, operation }],
        ['POST', '/admin/users/{userId}/reset-password', { version: 5, temporaryPassword: 'fixture-reset', reason: '账号本人申请' },
          { pathParams: { userId: record.id }, operation }],
      ])
    } finally {
      write.mockRestore()
    }
  })

  it('keeps the appointment block as a single failed operation with the server counts', async () => {
    const detail = { pendingCount: 3, ownerPendingCount: 1, doctorPendingCount: 2 }
    const failure = { code: 'UNFINISHED_APPOINTMENTS', message: '账号存在未处理预约', data: detail, traceId: 'm1403-test' }
    const write = vi.spyOn(api, 'write').mockRejectedValue(Object.assign(new Error(failure.message), {
      status: 409, ...failure,
    }))
    try {
      const operation = createWriteOperation()
      await expect(adminUsers.disable(record.id, 2, '账号调整', operation)).rejects.toMatchObject({
        status: 409, ...failure,
      })
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      write.mockRestore()
    }
  })
})
