import { describe, expect, it, vi } from 'vitest'
import { api, createWriteOperation } from '../src/api/client'
import { healthStandards, rangeError } from '../src/api/health-standards'

describe('M14-13 health standards', () => {
  it('distinguishes zero, blank, reversed and finite numeric ranges', () => {
    expect(rangeError('', '', '年龄')).toBe('')
    expect(rangeError(0, 12, '年龄')).toBe('')
    expect(rangeError(0, '', '年龄')).toContain('同时填写')
    expect(rangeError(7.5, 4, '参考区间')).toContain('下界不能大于上界')
    expect(rangeError('invalid', 4, '参考区间')).toContain('有效数值')
  })

  it('uses explicit null bounds for unrestricted age and sends versioned lifecycle actions', async () => {
    const input = { name: '联调标准', speciesCode: 'CAT', metricCode: 'FIXTURE',
      ageMinMonths: null, ageMaxMonths: null, description: '说明', conditionsNote: '条件', sourceNote: '来源' }
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const key = createWriteOperation()
      await healthStandards.create(input, key)
      await healthStandards.edit('11', { ...input, version: 2 })
      await healthStandards.publish('11', 3, key)
      await healthStandards.offline('11', 4, '测试下架', key)
      expect(write.mock.calls).toEqual([
        ['POST', '/staff/health/standards', input, { operation: key }],
        ['PATCH', '/staff/health/standards/{standardId}', { ...input, version: 2 }, { pathParams: { standardId: '11' } }],
        ['POST', '/staff/health/standards/{standardId}/publish', { version: 3 }, { pathParams: { standardId: '11' }, operation: key }],
        ['POST', '/staff/health/standards/{standardId}/offline', { version: 4, reason: '测试下架' }, { pathParams: { standardId: '11' }, operation: key }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
