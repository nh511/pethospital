import { api, createWriteOperation } from './client'
import type { HealthStandardCreateInput, HealthStandardPatchInput, HealthStandardView } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>

export const healthStandards = {
  list: (page: number, status?: HealthStandardView['status'], keyword?: string) =>
    api.get('/staff/health/standards', { params: { page, pageSize: 20, status, keyword } }),
  detail: (standardId: string) => api.get('/staff/health/standards/{standardId}', { pathParams: { standardId } }),
  create: (body: HealthStandardCreateInput, operation: Operation) => api.write('POST', '/staff/health/standards', body, { operation }),
  edit: (standardId: string, body: HealthStandardPatchInput) =>
    api.write('PATCH', '/staff/health/standards/{standardId}', body, { pathParams: { standardId } }),
  publish: (standardId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/health/standards/{standardId}/publish', { version }, { pathParams: { standardId }, operation }),
  offline: (standardId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/staff/health/standards/{standardId}/offline', { version, reason }, { pathParams: { standardId }, operation }),
}

export function rangeError(min: string | number, max: string | number, label: string) {
  if (min === '' && max === '') return ''
  if (min === '' || max === '') return label + '上下界必须同时填写或同时留空'
  if (!Number.isFinite(Number(min)) || !Number.isFinite(Number(max))) return label + '必须为有效数值'
  if (Number(min) > Number(max)) return label + '下界不能大于上界'
  return ''
}
