import { describe, expect, it, vi } from 'vitest'
import { api } from '../src/api/client'
import { reports, reportValue, reportWindowError } from '../src/api/reports'
import type { ReportMetric } from '../src/generated/api-types'

describe('M14-19 report meaning', () => {
  it('keeps zero counts, unavailable ratios and legacy numeric strings distinct', () => {
    expect(reportValue({ numerator: 0, denominator: null, value: 0 })).toBe(0)
    expect(reportValue({ numerator: 0, denominator: 0, value: null })).toBeNull()
    expect(reportValue({ numerator: 0, denominator: 1, value: 0 })).toBe(0)
    expect(reportValue({ numerator: '0', denominator: '0', value: null } as unknown as ReportMetric)).toBeNull()
    expect(reportValue({ numerator: '2', denominator: null, value: '2' } as unknown as ReportMetric)).toBe(2)
    expect(reportWindowError('2026-01-01T00:00:00Z', '2027-01-02T00:00:00Z')).toBe('')
    expect(reportWindowError('2026-01-01T00:00:00Z', '2027-01-03T00:00:00Z')).toContain('366')
  })

  it('requests the current doctor workload without an independently supplied doctor identity', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({} as never)
    try {
      const filter = { from: '2026-11-01T00:00:00Z', to: '2026-11-19T00:00:00Z', granularity: 'DAY' as const }
      await reports.workload(filter)
      expect(get).toHaveBeenCalledWith('/staff/reports/workload', { params: filter })
      expect(get.mock.calls[0][1]?.params).not.toHaveProperty('doctorId')
    } finally { get.mockRestore() }
  })
})
