import { api } from './client'

const answerFields = [
  { key: 'riskReasons', label: '风险原因' },
  { key: 'possibleCauses', label: '可能原因' },
  { key: 'followupQuestions', label: '追问' },
  { key: 'careAdvice', label: '护理建议' },
  { key: 'avoidActions', label: '应避免的操作' },
] as const

export const consultationDisclaimer = 'AI 生成可能有误，请以线下诊断为主。'

export function visibleAnswer(answer: unknown) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return []
  const fields = answer as Record<string, unknown>
  return answerFields.flatMap(({ key, label }) => {
    const candidate = fields[key]
    const items = Array.isArray(candidate) ? candidate.filter((item): item is string => typeof item === 'string') : []
    return items.length ? [{ label, items }] : []
  })
}

export const consultationTranscripts = {
  forAppointment: (appointmentId: string, afterSeq = 0) =>
    api.get('/staff/appointments/{appointmentId}/ai-session', {
      pathParams: { appointmentId }, params: { afterSeq, limit: 20 },
    }),
  auditList: (page: number) =>
    api.get('/admin/ai/sessions', { params: { page, pageSize: 20 } }),
  auditSession: (sessionId: string, afterSeq = 0) =>
    api.get('/admin/ai/sessions/{sessionId}', {
      pathParams: { sessionId }, params: { afterSeq, limit: 20, includeContext: false },
    }),
}
