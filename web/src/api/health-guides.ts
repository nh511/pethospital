import { api, createWriteOperation } from './client'
import type { HealthGuideCreateInput, HealthGuidePatchInput, HealthGuideView } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>

export const healthGuides = {
  list: (page: number, status?: HealthGuideView['status'], keyword?: string) =>
    api.get('/staff/health/guides', { params: { page, pageSize: 20, status, keyword } }),
  detail: (guideId: string) =>
    api.get('/staff/health/guides/{guideId}', { pathParams: { guideId } }),
  create: (body: HealthGuideCreateInput, operation: Operation) =>
    api.write('POST', '/staff/health/guides', body, { operation }),
  edit: (guideId: string, body: HealthGuidePatchInput) =>
    api.write('PATCH', '/staff/health/guides/{guideId}', body, { pathParams: { guideId } }),
  uploadCover: (file: File, operation: Operation) => api.upload(file, 'GUIDE', operation),
  publish: (guideId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/health/guides/{guideId}/publish', { version }, { pathParams: { guideId }, operation }),
  offline: (guideId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/staff/health/guides/{guideId}/offline', { version, reason }, { pathParams: { guideId }, operation }),
}
