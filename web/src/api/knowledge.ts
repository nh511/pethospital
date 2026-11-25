import { api, createWriteOperation } from './client'
import type { KnowledgeCreateDocumentInput, KnowledgePatchDocumentInput, KnowledgeCreateVersionInput, KnowledgePatchVersionInput } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>

export function knowledgeSourceError(url: string, fileId?: string | null) {
  if (!url.trim()) return fileId ? '' : '请提供 HTTPS 来源链接或上传来源附件'
  try {
    const source = new URL(url.trim())
    if (source.protocol === 'https:' && source.hostname && !source.username && !source.password) return ''
  } catch { /* Show the same validation for a malformed source. */ }
  return '来源链接须为 HTTPS 地址且不包含账号密码'
}

export const knowledge = {
  list: (page: number) => api.get('/staff/knowledge/documents', { params: { page, pageSize: 20 } }),
  document: (documentId: string) => api.get('/staff/knowledge/documents/{documentId}', { pathParams: { documentId } }),
  createDocument: (body: KnowledgeCreateDocumentInput, operation: Operation) =>
    api.write('POST', '/staff/knowledge/documents', body, { operation }),
  editDocument: (documentId: string, body: KnowledgePatchDocumentInput) =>
    api.write('PATCH', '/staff/knowledge/documents/{documentId}', body, { pathParams: { documentId } }),
  versions: (documentId: string, page: number) =>
    api.get('/staff/knowledge/documents/{documentId}/versions', { pathParams: { documentId }, params: { page, pageSize: 20 } }),
  version: (knowledgeVersionId: string) => api.get('/staff/knowledge/versions/{knowledgeVersionId}', { pathParams: { knowledgeVersionId } }),
  createVersion: (documentId: string, body: KnowledgeCreateVersionInput, operation: Operation) =>
    api.write('POST', '/staff/knowledge/documents/{documentId}/versions', body, { pathParams: { documentId }, operation }),
  editVersion: (knowledgeVersionId: string, body: KnowledgePatchVersionInput) =>
    api.write('PATCH', '/staff/knowledge/versions/{knowledgeVersionId}', body, { pathParams: { knowledgeVersionId } }),
  submit: (knowledgeVersionId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/knowledge/versions/{knowledgeVersionId}/submit-review', { version }, { pathParams: { knowledgeVersionId }, operation }),
  review: (knowledgeVersionId: string, version: number, decision: 'APPROVE' | 'REJECT', reviewNote: string, operation: Operation) =>
    api.write('POST', '/staff/knowledge/versions/{knowledgeVersionId}/review', { version, decision, reviewNote: reviewNote.trim() || undefined }, { pathParams: { knowledgeVersionId }, operation }),
  upload: (file: File, operation: Operation) => api.upload(file, 'KNOWLEDGE', operation),
  sourceTicket: (fileId: string, businessId: string, operation: Operation) =>
    api.write('POST', '/files/{fileId}/download-ticket', { businessType: 'KNOWLEDGE_VERSION', businessId }, { pathParams: { fileId }, operation }),
}
