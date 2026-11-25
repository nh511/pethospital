import { api } from './client'
import type { ReportMetric } from '../generated/api-types'

export type ReportFilter = { from: string; to: string; granularity: 'DAY' | 'WEEK' | 'MONTH' }

export function reportWindowError(from: string, to: string) {
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '请填写有效的报表时间范围'
  if (start >= end) return '开始时间须早于结束时间'
  if (end - start > 366 * 86400000) return '报表范围最多为 366 天'
  return ''
}

export function reportValue(metric: ReportMetric) {
  if (metric.denominator != null && Number(metric.denominator) === 0 || metric.value == null) return null
  const value = Number(metric.value)
  return Number.isFinite(value) ? value : null
}

export const reports = {
  overview: (filter: ReportFilter) => api.get('/admin/reports/overview', { params: filter }),
  appointments: (filter: ReportFilter) => api.get('/admin/reports/appointments', { params: filter }),
  ai: (filter: ReportFilter) => api.get('/admin/reports/ai', { params: filter }),
  doctors: (filter: ReportFilter) => api.get('/admin/reports/doctors', { params: filter }),
  pets: (filter: ReportFilter) => api.get('/admin/reports/pets', { params: { ...filter, limit: 20 } }),
  content: (filter: ReportFilter) => api.get('/admin/reports/content', { params: { ...filter, limit: 20 } }),
  modelUsage: (filter: ReportFilter) => api.get('/admin/reports/model-usage', { params: filter }),
  workload: (filter: ReportFilter) => api.get('/staff/reports/workload', { params: filter }),
}
