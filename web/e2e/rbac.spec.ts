import { expect, test } from '@playwright/test'

test('RBAC shows server conflicts and retains unsaved input until explicit reload', async ({ page }) => {
  let roleVersion = 2
  let saves = 0
  const profile = {
    id: '1', displayName: '测试管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null,
    permissions: ['admin:rbac:view', 'admin:rbac:manage'],
  }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const method = route.request().method()
    if (path === '/admin/users/1/roles' && method === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({ userVersion: 3, roleIds: ['-1102'] })
      await route.fulfill({ status: 409, json: { code: 'LAST_ADMIN_PROTECTED',
        message: '不能移除最后一个有效管理员', data: null, traceId: 'rbac-fixture' } })
      return
    }
    if (path === '/admin/menus/11' && method === 'PATCH') {
      expect(route.request().postDataJSON()).toMatchObject({ version: 4, parentId: '12' })
      await route.fulfill({ status: 400, json: { code: 'VALIDATION_ERROR',
        message: '菜单父子关系不能形成循环', data: null, traceId: 'rbac-fixture' } })
      return
    }
    if (path === '/admin/roles/-1103' && method === 'PATCH') {
      saves++
      expect(route.request().postDataJSON()).toMatchObject({ version: 2, name: '未保存草稿' })
      roleVersion = 3
      await route.fulfill({ status: 409, json: { code: 'VERSION_CONFLICT',
        message: '数据已更新，请刷新后重试', data: null, traceId: 'rbac-fixture' } })
      return
    }
    const admin = { id: '-1103', code: 'ADMIN', name: '管理员', status: 'ACTIVE', version: roleVersion }
    const doctor = { id: '-1102', code: 'DOCTOR', name: '医生', status: 'ACTIVE', version: 0 }
    const child = { id: '12', name: '子菜单', parentId: '11', kind: 'MENU', routePath: '/admin/child',
      permissionCode: 'profile:update', sortNo: 0, status: 'ACTIVE', version: 0, children: [] }
    const parent = { id: '11', name: '父菜单', parentId: null, kind: 'MENU', routePath: '/admin/parent',
      permissionCode: 'profile:view', sortNo: 0, status: 'ACTIVE', version: 4, children: [child] }
    const data = path === '/auth/web/login'
      ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/admin/roles' ? { items: [admin, doctor], total: 2, page: 1, pageSize: 100 }
      : path === '/admin/menus' ? [parent]
      : path === '/admin/roles/-1103/menus' ? { roleId: '-1103', menuIds: ['11'], roleVersion }
      : path === '/admin/users/1/roles' ? { userId: '1', roleIds: ['-1103', '-1102'], userVersion: 3 }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'rbac-fixture' } })
  })

  await page.goto('/admin/rbac')
  await page.getByLabel('账号', { exact: true }).fill('admin-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('combobox', { name: '角色列表', exact: true }).selectOption('-1103')
  await expect(page.getByRole('checkbox', { name: '父菜单（profile:view）' })).toBeChecked()
  await page.getByLabel('角色名称').fill('未保存草稿')
  await page.getByRole('button', { name: '保存角色', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('数据已更新，请刷新后重试')
  await expect(page.getByLabel('角色名称')).toHaveValue('未保存草稿')
  expect(saves).toBe(1)
  await page.getByRole('button', { name: '重新读取服务器版本' }).click()
  await expect(page.getByLabel('角色名称')).toHaveValue('管理员')

  await page.getByRole('combobox', { name: '菜单节点', exact: true }).selectOption('11')
  await page.getByRole('combobox', { name: '上级菜单', exact: true }).selectOption('12')
  await page.getByRole('button', { name: '保存菜单' }).click()
  await expect(page.getByRole('alert')).toContainText('菜单父子关系不能形成循环')

  await page.getByLabel('用户编号').fill('1')
  await page.getByRole('button', { name: '读取用户角色' }).click()
  await page.getByRole('checkbox', { name: '管理员', exact: true }).uncheck()
  await page.getByRole('button', { name: '保存用户角色' }).click()
  await expect(page.getByRole('alert')).toContainText('不能移除最后一个有效管理员')
})
