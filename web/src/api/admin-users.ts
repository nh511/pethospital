import { api, createWriteOperation } from './client'
import type { AdminUserCreateInput, AdminUserPatchInput } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>

export const adminUsers = {
  list: (page: number) => api.get('/admin/users', { params: { page, pageSize: 20 } }),
  detail: (userId: string) => api.get('/admin/users/{userId}', { pathParams: { userId } }),
  create: (body: AdminUserCreateInput) => api.write('POST', '/admin/users', body),
  update: (userId: string, body: AdminUserPatchInput) =>
    api.write('PATCH', '/admin/users/{userId}', body, { pathParams: { userId } }),
  disable: (userId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/admin/users/{userId}/disable', { version, reason }, { pathParams: { userId }, operation }),
  enable: (userId: string, version: number, operation: Operation) =>
    api.write('POST', '/admin/users/{userId}/enable', { version }, { pathParams: { userId }, operation }),
  resetPassword: (userId: string, version: number, temporaryPassword: string, reason: string, operation: Operation) =>
    api.write('POST', '/admin/users/{userId}/reset-password', { version, temporaryPassword, reason }, {
      pathParams: { userId }, operation,
    }),
}
