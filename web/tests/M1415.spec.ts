import { describe, expect, it, vi } from 'vitest'
import { api, createWriteOperation } from '../src/api/client'
import { knowledge, knowledgeSourceError } from '../src/api/knowledge'

describe('M14-15 knowledge review', () => {
  it('requires an attributable source and rejects URLs carrying credentials or executable schemes', () => {
    expect(knowledgeSourceError('', null)).toContain('来源')
    expect(knowledgeSourceError('', '31')).toBe('')
    expect(knowledgeSourceError('https://example.org/handbook?chapter=2')).toBe('')
    for (const source of ['javascript:alert(1)', 'http://example.org/a', 'https://account:secret@example.org/a', 'invalid']) {
      expect(knowledgeSourceError(source)).toContain('HTTPS')
    }
  })

  it('scopes attachment tickets to the reviewed version and sends optimistic review revisions with independent keys', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const reviewKey = createWriteOperation()
      const ticketKey = createWriteOperation()
      await knowledge.review('71', 3, 'REJECT', '  补充来源  ', reviewKey)
      await knowledge.sourceTicket('31', '71', ticketKey)
      expect(write.mock.calls).toEqual([
        ['POST', '/staff/knowledge/versions/{knowledgeVersionId}/review',
          { version: 3, decision: 'REJECT', reviewNote: '补充来源' }, { pathParams: { knowledgeVersionId: '71' }, operation: reviewKey }],
        ['POST', '/files/{fileId}/download-ticket', { businessType: 'KNOWLEDGE_VERSION', businessId: '71' },
          { pathParams: { fileId: '31' }, operation: ticketKey }],
      ])
    } finally { write.mockRestore() }
  })
})
