import { api } from './client'

export function logWindowError(from: string, to: string, now = Date.now()) {
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '请填写有效的开始和结束时间'
  if (start >= end) return '开始时间须早于结束时间'
  if (end - start > 31 * 86400000) return '查询时间范围最多为 31 天'
  if (end > now + 60000) return '结束时间不能晚于当前时间'
  return ''
}

export function localLogTime(instant: Date) {
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export type AuditFilter = { from: string; to: string; actorUserId?: string; resourceType?: string; resourceId?: string; action?: string }
export type CallFilter = { from: string; to: string; callKind?: string; provider?: string; model?: string; status?: string }
export const operationsLogs = {
  audits: async (filter: AuditFilter, page: number) => {
    const result = await api.get('/admin/audit-logs', { params: { ...filter, page, pageSize: 20 } })
    return { ...result, total: Number(result.total) }
  },
  calls: async (filter: CallFilter, page: number) => {
    const result = await api.get('/admin/ai/call-logs', { params: { ...filter, includeContext: false, page, pageSize: 20 } })
    return { ...result, total: Number(result.total), items: result.items.map(item => ({ ...item,
      latencyMs: item.latencyMs == null ? item.latencyMs : Number(item.latencyMs),
    })) }
  },
}
