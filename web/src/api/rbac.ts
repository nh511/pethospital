import { api } from './client'
import type {
  AdminMenuCreateInput, AdminMenuPatchInput, RoleCreateInput, RoleMenusCommand, RolePatchInput, UserRolesCommand,
} from '../generated/api-types'

export const rbac = {
  roles: (page: number) => api.get('/admin/roles', { params: { page, pageSize: 100 } }),
  menus: () => api.get('/admin/menus'),
  roleMenus: (roleId: string) => api.get('/admin/roles/{roleId}/menus', { pathParams: { roleId } }),
  userRoles: (userId: string) => api.get('/admin/users/{userId}/roles', { pathParams: { userId } }),
  createRole: (body: RoleCreateInput) => api.write('POST', '/admin/roles', body),
  editRole: (roleId: string, body: RolePatchInput) => api.write('PATCH', '/admin/roles/{roleId}', body, { pathParams: { roleId } }),
  createMenu: (body: AdminMenuCreateInput) => api.write('POST', '/admin/menus', body),
  editMenu: (menuId: string, body: AdminMenuPatchInput) => api.write('PATCH', '/admin/menus/{menuId}', body, { pathParams: { menuId } }),
  saveRoleMenus: (roleId: string, body: RoleMenusCommand) => api.write('PUT', '/admin/roles/{roleId}/menus', body, { pathParams: { roleId } }),
  saveUserRoles: (userId: string, body: UserRolesCommand) => api.write('PUT', '/admin/users/{userId}/roles', body, { pathParams: { userId } }),
}
