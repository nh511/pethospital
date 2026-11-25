import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, createWriteOperation } from '../src/api/client'
import { mayReviseMedicalRecord, medicalRecords, medicalRevisionInput } from '../src/api/medical-records'
import type { MedicalRecordHeader, MedicalRecordView } from '../src/generated/api-types'

const content: MedicalRecordView = {
  chiefComplaint: '测试主诉', examination: '测试检查', diagnosis: '原版诊断', treatment: '测试处理',
  medications: [{ name: '测试药物', dosage: '测试剂量', frequency: '测试频次', duration: '测试疗程' }],
  allergies: [], chronicConditions: [], followupAdvice: null, followupAt: null,
}
const header: MedicalRecordHeader = {
  id: '10', appointmentId: '25', status: 'SUBMITTED', doctorId: '5', doctorName: '测试医生', petId: '7',
  submittedAt: '2026-11-18T10:00:00Z', revisionNo: 1, version: 2,
}

describe('M14-09 medical history and revision', () => {
  it('enables revision only for the author and copies content before allowing edits', () => {
    expect(mayReviseMedicalRecord(header, '5', false)).toBe(true)
    expect(mayReviseMedicalRecord(header, '6', false)).toBe(false)
    expect(mayReviseMedicalRecord(header, '5', true)).toBe(false)
    expect(mayReviseMedicalRecord({ ...header, status: 'DRAFT' }, '5', false)).toBe(false)
    const draft = medicalRevisionInput(content)
    draft.diagnosis = '编辑中的诊断'
    draft.medications![0].name = '编辑中的药物'
    expect(content.diagnosis).toBe('原版诊断')
    expect(content.medications[0].name).toBe('测试药物')
  })

  it('uses a versioned revision and requests attachments from the exact version', async () => {
    const write = vi.spyOn(api, 'write')
      .mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', '病历已更新'))
      .mockResolvedValueOnce({ url: 'https://fixture.invalid/temporary' } as never)
    try {
      const draft = medicalRevisionInput(content)
      const revision = { version: 2, reason: '测试修订', medicalRecord: draft, attachmentIds: ['99'] }
      const edit = createWriteOperation()
      const download = createWriteOperation()
      await expect(medicalRecords.revise(header.id, revision, edit)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      await medicalRecords.versionTicket('98', '50', download)
      expect(write.mock.calls).toEqual([
        ['POST', '/staff/medical-records/{recordId}/revisions', revision, { pathParams: { recordId: header.id }, operation: edit }],
        ['POST', '/files/{fileId}/download-ticket', { businessType: 'MEDICAL_VERSION', businessId: '50' }, { pathParams: { fileId: '98' }, operation: download }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
