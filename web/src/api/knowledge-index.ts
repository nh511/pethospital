import { api, createWriteOperation } from './client'
import type { KnowledgeDocument, KnowledgeVersionSummary, KnowledgeIndexJob, KnowledgeSearchInput } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>
// Fixed BGE model, splitter and dimensions from the server's EmbeddingIndexAdapter.
export const embeddingProfile = '282583d976e07fd471f4701e15d20d0b15420790d84a3540bbc190686f3e1307'

export function canPublishKnowledge(document: KnowledgeDocument | undefined, version: KnowledgeVersionSummary | undefined, job: KnowledgeIndexJob | undefined) {
  return !!document && !!version && !!job && version.documentId === document.documentId
    && version.reviewStatus === 'APPROVED' && job.knowledgeVersionId === version.knowledgeVersionId
    && job.embeddingProfile === embeddingProfile && job.status === 'READY'
    && job.expectedChunks > 0 && job.indexedChunks === job.expectedChunks
    && !(document.status === 'PUBLISHED' && document.activeVersionId === version.knowledgeVersionId)
}

export const knowledgeIndex = {
  create: (knowledgeVersionId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/knowledge/versions/{knowledgeVersionId}/index-jobs', { version, embeddingProfile }, { pathParams: { knowledgeVersionId }, operation }),
  job: (jobId: string) => api.get('/staff/knowledge/index-jobs/{jobId}', { pathParams: { jobId } }),
  publish: (documentId: string, knowledgeVersionId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/knowledge/documents/{documentId}/publish', { version, knowledgeVersionId }, { pathParams: { documentId }, operation }),
  offline: (documentId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/staff/knowledge/documents/{documentId}/offline', { version, reason }, { pathParams: { documentId }, operation }),
  search: (body: KnowledgeSearchInput, operation: Operation) => api.write('POST', '/staff/knowledge/search-preview', body, { operation }),
}
