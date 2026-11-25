import { describe, expect, it, vi } from 'vitest'
import { api, createWriteOperation } from '../src/api/client'
import { canPublishKnowledge, embeddingProfile, knowledgeIndex } from '../src/api/knowledge-index'
import type { KnowledgeDocument, KnowledgeVersionSummary, KnowledgeIndexJob } from '../src/generated/api-types'

describe('M14-16 knowledge publication gate', () => {
  const doc = { documentId: '61', status: 'DRAFT', activeVersionId: null } as KnowledgeDocument
  const version = { documentId: '61', knowledgeVersionId: '71', reviewStatus: 'APPROVED' } as KnowledgeVersionSummary
  const ready = { knowledgeVersionId: '71', embeddingProfile, status: 'READY', expectedChunks: 2, indexedChunks: 2 } as KnowledgeIndexJob

  it('requires complete READY chunks for the same approved version and current embedding profile', () => {
    expect(canPublishKnowledge(doc, version, ready)).toBe(true)
    for (const status of ['QUEUED', 'RUNNING', 'FAILED'] as const) expect(canPublishKnowledge(doc, version, { ...ready, status })).toBe(false)
    expect(canPublishKnowledge(doc, version, { ...ready, indexedChunks: 1 })).toBe(false)
    expect(canPublishKnowledge(doc, version, { ...ready, expectedChunks: 0, indexedChunks: 0 })).toBe(false)
    expect(canPublishKnowledge(doc, version, { ...ready, embeddingProfile: 'a'.repeat(64) })).toBe(false)
    expect(canPublishKnowledge(doc, version, { ...ready, knowledgeVersionId: '72' })).toBe(false)
    expect(canPublishKnowledge(doc, { ...version, reviewStatus: 'IN_REVIEW' }, ready)).toBe(false)
    expect(canPublishKnowledge({ ...doc, documentId: '62' }, version, ready)).toBe(false)
    expect(canPublishKnowledge({ ...doc, status: 'PUBLISHED', activeVersionId: '71' }, version, ready)).toBe(false)
    expect(canPublishKnowledge({ ...doc, status: 'OFFLINE', activeVersionId: null }, version, ready)).toBe(true)
  })

  it('uses a fresh operation for a failed-job retry and passes the independent document version when publishing', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const first = createWriteOperation()
      const retry = createWriteOperation()
      await knowledgeIndex.create('71', 2, first)
      await knowledgeIndex.create('71', 2, retry)
      await knowledgeIndex.publish('61', '71', 4, createWriteOperation())
      expect(first.key).not.toBe(retry.key)
      expect(write.mock.calls[1]).toEqual(['POST', '/staff/knowledge/versions/{knowledgeVersionId}/index-jobs',
        { version: 2, embeddingProfile }, { pathParams: { knowledgeVersionId: '71' }, operation: retry }])
      expect(write.mock.calls[2][2]).toEqual({ version: 4, knowledgeVersionId: '71' })
    } finally { write.mockRestore() }
  })
})
