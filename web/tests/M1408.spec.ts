import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, createWriteOperation } from '../src/api/client'
import { blankMedicalRecord, hasRequiredMedicalFields, medicalRecords } from '../src/api/medical-records'

describe('M14-08 medical draft and completion', () => {
  it('requires doctor-entered fields and a complete medication row', () => {
    const record = blankMedicalRecord()
    expect(hasRequiredMedicalFields(record)).toBe(false)
    Object.assign(record, { chiefComplaint: '测试主诉', examination: '测试检查', diagnosis: ' ', treatment: '测试方案' })
    expect(hasRequiredMedicalFields(record)).toBe(false)
    record.diagnosis = '医生录入的测试诊断'
    expect(hasRequiredMedicalFields(record)).toBe(true)
    record.medications = [{ name: '测试药物', dosage: '', frequency: '测试频次', duration: '测试疗程' }]
    expect(hasRequiredMedicalFields(record)).toBe(false)
    record.medications[0].dosage = '测试剂量'
    expect(hasRequiredMedicalFields(record)).toBe(true)
  })

  it('keeps draft and appointment versions separate and sends attachments and one explicit completion', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValueOnce({ draft: { version: 2 } } as never)
      .mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', '病历草稿已变化'))
    try {
      const record = { ...blankMedicalRecord(), chiefComplaint: '医生录入', examination: '检查',
        diagnosis: '测试诊断', treatment: '测试诊疗方案' }
      const save = { version: 1, medicalRecord: record, attachmentIds: ['3420'] }
      const complete = { ...save, version: 8, recordVersion: 2 }
      const operation = createWriteOperation()
      await medicalRecords.save('1010', save)
      await expect(medicalRecords.complete('1010', complete, operation)).rejects.toMatchObject({
        status: 409, code: 'VERSION_CONFLICT',
      })
      expect(write.mock.calls).toEqual([
        ['PUT', '/staff/appointments/{appointmentId}/medical-draft', save, { pathParams: { appointmentId: '1010' } }],
        ['POST', '/staff/appointments/{appointmentId}/complete', complete, { pathParams: { appointmentId: '1010' }, operation }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
