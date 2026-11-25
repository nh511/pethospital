import { describe, expect, it, vi } from 'vitest'
import { api, createWriteOperation } from '../src/api/client'
import { emptyCondition, expressionError, readExpression, triageRules, type TriageExpression } from '../src/api/triage-rules'

describe('M14-14 triage rules', () => {
  it('reconstructs a nested whitelist expression and requires structured valid values', () => {
    const rule = {
      operator: 'ALL', children: [
        { fact: 'SYMPTOM', code: 'SEIZURE', operator: 'IS_PRESENT', discarded: 'unexpected expression property' },
        { operator: 'ANY', children: [
          { fact: 'SCREENING', code: 'known', operator: 'IN', values: ['YES', 'NO'] },
          { fact: 'DURATION_MINUTES', code: 'SEIZURE', operator: 'GTE', value: 0 },
        ] },
      ],
    }
    const expression = readExpression(rule)!
    expect(expressionError(expression)).toBe('')
    expect(expression).toMatchObject({ operator: 'ALL' })
    expect(JSON.stringify(expression)).not.toContain('discarded')
    expect(expressionError(emptyCondition())).toContain('条件代码')
    expect(readExpression({ operator: 'RUN', code: 'invalid' })).toBeUndefined()
    expect(expressionError({ fact: 'SCREENING', code: 'value', operator: 'IN', values: ['YES', 'yes'] })).toContain('不重复')
    expect(expressionError({ fact: 'DURATION_MINUTES', code: 'SEIZURE', operator: 'GTE', value: -1 })).toContain('整数分钟')
    const tooDeep = Array.from({ length: 5 }).reduce<TriageExpression>(child => ({ operator: 'ALL', children: [child] }),
      { fact: 'SYMPTOM', operator: 'IS_PRESENT', code: 'SEIZURE' })
    expect(expressionError(tooDeep)).toContain('5 层')
  })

  it('runs a dry preview and sends the original version for a review action', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const testKey = createWriteOperation()
      const reviewKey = createWriteOperation()
      const body = { speciesCode: 'CAT', content: '否定样例', screeningAnswers: { breathing: 'UNKNOWN' } } as const
      await triageRules.preview(body, testKey)
      await triageRules.review('13', 4, 'REJECT', '测试意见', reviewKey)
      expect(write.mock.calls).toEqual([
        ['POST', '/staff/triage-rules/test', body, { operation: testKey }],
        ['POST', '/staff/triage-rules/{ruleId}/review', { version: 4, decision: 'REJECT', reviewNote: '测试意见' },
          { pathParams: { ruleId: '13' }, operation: reviewKey }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
