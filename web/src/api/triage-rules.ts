import { api, createWriteOperation } from './client'
import type { TriageRuleCreateInput, TriageRulePatchInput, TriageRulePreviewInput, TriageRuleView } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>
export type Species = TriageRuleView['speciesCode']
type Condition =
  | { fact: 'SYMPTOM'; operator: 'IS_PRESENT'; code: string }
  | { fact: 'DURATION_MINUTES'; operator: 'GTE' | 'LTE'; code: string; value: number | '' }
  | { fact: 'SCREENING'; operator: 'EQ'; code: string; value: string }
  | { fact: 'SCREENING'; operator: 'IN'; code: string; values: string[] }
export type TriageExpression = Condition | { operator: 'ALL' | 'ANY'; children: TriageExpression[] }
export const codePattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

export function emptyCondition(): Condition {
  return { fact: 'SYMPTOM', code: '', operator: 'IS_PRESENT' }
}

export function readExpression(value: unknown): TriageExpression | undefined {
  if (!value || typeof value !== 'object') return
  const node = value as Record<string, unknown>
  if ((node.operator === 'ALL' || node.operator === 'ANY') && Array.isArray(node.children)) {
    const children = node.children.map(readExpression)
    if (children.every(child => child !== undefined)) return { operator: node.operator, children }
  }
  if (typeof node.code !== 'string') return
  if (node.fact === 'SYMPTOM' && node.operator === 'IS_PRESENT') {
    return { fact: node.fact, operator: node.operator, code: node.code }
  }
  if (node.fact === 'DURATION_MINUTES' && (node.operator === 'GTE' || node.operator === 'LTE') && typeof node.value === 'number') {
    return { fact: node.fact, operator: node.operator, code: node.code, value: node.value }
  }
  if (node.fact === 'SCREENING') {
    if (node.operator === 'EQ' && typeof node.value === 'string') {
      return { fact: node.fact, operator: node.operator, code: node.code, value: node.value }
    }
    if (node.operator === 'IN' && Array.isArray(node.values) && node.values.every(item => typeof item === 'string')) {
      return { fact: node.fact, operator: node.operator, code: node.code, values: [...node.values] }
    }
  }
}

export function expressionError(root: TriageExpression) {
  let count = 0
  function validate(node: TriageExpression, depth: number): string {
    if (depth > 5 || ++count > 50) return '规则最多包含 5 层、50 个节点'
    if ('children' in node) {
      if (!node.children.length || node.children.length > 20) return '每个条件组需要 1 到 20 个子条件'
      for (const child of node.children) {
        const error = validate(child, depth + 1)
        if (error) return error
      }
      return ''
    }
    if (!codePattern.test(node.code.trim())) return '请填写有效的条件代码'
    if (node.fact === 'DURATION_MINUTES' && (node.value === '' || !Number.isInteger(node.value) || node.value < 0 || node.value > 525600)) {
      return '持续时间需为 0 到 525600 的整数分钟'
    }
    if (node.fact === 'SCREENING') {
      const codes = (node.operator === 'IN' ? node.values : [node.value]).map(value => value.trim().toUpperCase())
      if (!codes.length || codes.length > 20 || codes.some(code => !codePattern.test(code)) || new Set(codes).size !== codes.length) {
        return '筛查选项需包含 1 到 20 个不重复的有效代码'
      }
    }
    return ''
  }
  return validate(root, 1)
}

export const triageRules = {
  list: (page: number, ruleCode?: string, reviewStatus?: TriageRuleView['reviewStatus']) =>
    api.get('/staff/triage-rules', { params: { page, pageSize: 20, ruleCode, reviewStatus } }),
  detail: (ruleId: string) => api.get('/staff/triage-rules/{ruleId}', { pathParams: { ruleId } }),
  create: (body: TriageRuleCreateInput, operation: Operation) => api.write('POST', '/staff/triage-rules', body, { operation }),
  edit: (ruleId: string, body: TriageRulePatchInput) =>
    api.write('PATCH', '/staff/triage-rules/{ruleId}', body, { pathParams: { ruleId } }),
  submit: (ruleId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/triage-rules/{ruleId}/submit-review', { version }, { pathParams: { ruleId }, operation }),
  review: (ruleId: string, version: number, decision: 'APPROVE' | 'REJECT', reviewNote: string, operation: Operation) =>
    api.write('POST', '/staff/triage-rules/{ruleId}/review', { version, decision, reviewNote: reviewNote || undefined }, { pathParams: { ruleId }, operation }),
  enable: (ruleId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/triage-rules/{ruleId}/enable', { version }, { pathParams: { ruleId }, operation }),
  disable: (ruleId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/staff/triage-rules/{ruleId}/disable', { version, reason }, { pathParams: { ruleId }, operation }),
  preview: (body: TriageRulePreviewInput, operation: Operation) => api.write('POST', '/staff/triage-rules/test', body, { operation }),
}
