import { describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../src/api/client'
import { consultationTranscripts, visibleAnswer } from '../src/api/consultation-transcripts'

describe('M14-11 consultation transcript and audit', () => {
  it('reads by appointment and only requests the explicitly selected audit session', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new ApiError(404, 'AI_SESSION_NOT_FOUND', '会话不存在'))
      .mockResolvedValue({} as never)
    try {
      await expect(consultationTranscripts.forAppointment('24')).rejects.toMatchObject({ status: 404 })
      await consultationTranscripts.auditList(2)
      await consultationTranscripts.auditSession('31', 20)
      expect(get.mock.calls).toEqual([
        ['/staff/appointments/{appointmentId}/ai-session', { pathParams: { appointmentId: '24' }, params: { afterSeq: 0, limit: 20 } }],
        ['/admin/ai/sessions', { params: { page: 2, pageSize: 20 } }],
        ['/admin/ai/sessions/{sessionId}', { pathParams: { sessionId: '31' }, params: { afterSeq: 20, limit: 20, includeContext: false } }],
      ])
    } finally {
      get.mockRestore()
    }
  })

  it('accepts only known public text fields from the structured answer', () => {
    expect(visibleAnswer({
      riskReasons: ['公开风险原因', { hidden: true }, 5], careAdvice: ['公开建议'],
      reasoning_content: ['不应展示的推理'], hiddenReasoning: ['不可见内容'],
    })).toEqual([{ label: '风险原因', items: ['公开风险原因'] }, { label: '护理建议', items: ['公开建议'] }])
    expect(visibleAnswer(null)).toEqual([])
  })
})
