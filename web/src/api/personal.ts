import { api, ApiError, createWriteOperation } from './client'
import type { FileDownloadTicketInput, ProfilePatchInput } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>
export const personal = {
  notices: (page: number, unread?: boolean) => api.get('/notices', { params: { page, pageSize: 20, unread } }),
  readNotice: (noticeId: string, operation: Operation) => api.write('POST', '/notices/{noticeId}/read', undefined, { pathParams: { noticeId }, operation }),
  profile: () => api.get('/me'),
  editProfile: (body: ProfilePatchInput) => api.write('PATCH', '/me', body),
  changePassword: (oldPassword: string, newPassword: string) => api.write('POST', '/me/change-password', { oldPassword, newPassword }),
}

export async function freshFileDownload(fileId: string, businessType: NonNullable<FileDownloadTicketInput['businessType']>, businessId: string) {
  const request = () => api.write('POST', '/files/{fileId}/download-ticket', { businessType, businessId },
    { pathParams: { fileId }, operation: createWriteOperation() })
  let ticket = await request()
  if (Date.parse(ticket.expiresAt) <= Date.now()) ticket = await request()
  if (!Number.isFinite(Date.parse(ticket.expiresAt)) || Date.parse(ticket.expiresAt) <= Date.now()) {
    throw new ApiError(502, 'DOWNLOAD_TICKET_EXPIRED', '下载票据已过期，请重新获取')
  }
  const url = new URL(ticket.url)
  if (!['https:', 'http:'].includes(url.protocol)) throw new ApiError(502, 'INVALID_DOWNLOAD_URL', '无效的下载地址')
  return url.href
}
