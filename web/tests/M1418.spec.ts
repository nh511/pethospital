import { describe, expect, it, vi } from 'vitest'
import { api } from '../src/api/client'
import { logWindowError, operationsLogs } from '../src/api/operations-logs'

describe('M14-18 operations log scope', () => {
  it('validates exclusive positive windows, maximum duration and a future cutoff', () => {
    const now = Date.parse('2026-11-19T04:00:00Z')
    expect(logWindowError('2026-10-19T04:00:00Z', '2026-11-19T04:00:00Z', now)).toBe('')
    expect(logWindowError('2026-10-18T04:00:00Z', '2026-11-19T04:00:00Z', now)).toContain('31 天')
    expect(logWindowError('2026-11-19T04:00:00Z', '2026-11-19T04:00:00Z', now)).toContain('早于')
    expect(logWindowError('invalid', '2026-11-19T04:00:00Z', now)).toContain('有效')
    expect(logWindowError('2026-11-19T03:00:00Z', '2026-11-19T04:02:00Z', now)).toContain('当前时间')
  })

  it('requests metadata with context explicitly disabled and retains filters across pagination', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ total: '1', items: [{ latencyMs: '0' }] } as never)
    try {
      const filter = { from: '2026-11-18T04:00:00Z', to: '2026-11-19T04:00:00Z', model: 'model-fixture' }
      const result = await operationsLogs.calls(filter, 2)
      expect(result.total).toBe(1)
      expect(result.items[0].latencyMs).toBe(0)
      expect(get).toHaveBeenCalledWith('/admin/ai/call-logs', { params: { ...filter, includeContext: false, page: 2, pageSize: 20 } })
    } finally { get.mockRestore() }
  })
})
