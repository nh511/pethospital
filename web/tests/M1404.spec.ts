import { describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../src/api/client'
import { rbac } from '../src/api/rbac'

describe('M14-04 RBAC requests', () => {
  it('loads bindings separately and submits the version from each binding', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([] as never)
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      await rbac.roles(2)
      await rbac.menus()
      await rbac.roleMenus('-1103')
      await rbac.userRoles('1234567890123456789')
      await rbac.saveRoleMenus('-1103', { roleVersion: 3, menuIds: ['-1201', '999999999999999999'] })
      await rbac.saveUserRoles('1234567890123456789', { userVersion: 2, roleIds: ['-1102'] })
      expect(get.mock.calls).toEqual([
        ['/admin/roles', { params: { page: 2, pageSize: 100 } }],
        ['/admin/menus'],
        ['/admin/roles/{roleId}/menus', { pathParams: { roleId: '-1103' } }],
        ['/admin/users/{userId}/roles', { pathParams: { userId: '1234567890123456789' } }],
      ])
      expect(write.mock.calls).toEqual([
        ['PUT', '/admin/roles/{roleId}/menus', { roleVersion: 3, menuIds: ['-1201', '999999999999999999'] },
          { pathParams: { roleId: '-1103' } }],
        ['PUT', '/admin/users/{userId}/roles', { userVersion: 2, roleIds: ['-1102'] },
          { pathParams: { userId: '1234567890123456789' } }],
      ])
    } finally {
      get.mockRestore()
      write.mockRestore()
    }
  })

  it('returns the server protection, menu cycle and stale version without replay', async () => {
    const write = vi.spyOn(api, 'write')
      .mockRejectedValueOnce(new ApiError(409, 'LAST_ADMIN_PROTECTED', '不能移除最后一个有效管理员'))
      .mockRejectedValueOnce(new ApiError(400, 'VALIDATION_ERROR', '菜单不能形成循环'))
      .mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', '数据已更新，请刷新后重试'))
    try {
      await expect(rbac.saveUserRoles('1', { roleIds: ['-1102'], userVersion: 0 }))
        .rejects.toMatchObject({ code: 'LAST_ADMIN_PROTECTED' })
      await expect(rbac.editMenu('2', {
        name: '测试节点', parentId: '3', kind: 'MENU', sortNo: 1, status: 'ACTIVE', version: 5,
      })).rejects.toMatchObject({ status: 400, message: '菜单不能形成循环' })
      await expect(rbac.editRole('-1103', { name: '测试管理员', version: 1 }))
        .rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' })
      expect(write).toHaveBeenCalledTimes(3)
    } finally {
      write.mockRestore()
    }
  })
})
