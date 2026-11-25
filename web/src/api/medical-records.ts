import { api, createWriteOperation } from './client'
import type {
  MedicalCompleteInput, MedicalDraftSaveInput, MedicalRecordHeader, MedicalRecordInput, MedicalRecordView, MedicalRevisionInput,
} from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>

export const medicalTextFields = [
  { key: 'chiefComplaint', label: '临床主诉' },
  { key: 'examination', label: '检查结果' },
  { key: 'diagnosis', label: '诊断' },
  { key: 'treatment', label: '治疗方案' },
] as const

export function blankMedicalRecord(): MedicalRecordInput {
  return { chiefComplaint: '', examination: '', diagnosis: '', treatment: '', medications: [] }
}

export function hasRequiredMedicalFields(record: MedicalRecordInput) {
  return medicalTextFields.every(({ key }) => !!record[key].trim())
    && (record.medications ?? []).every(medicine => Object.values(medicine).every(value => !!value.trim()))
}

export function medicalRevisionInput(record: MedicalRecordView): MedicalRecordInput {
  return {
    chiefComplaint: record.chiefComplaint ?? '', examination: record.examination ?? '',
    diagnosis: record.diagnosis ?? '', treatment: record.treatment ?? '',
    medications: record.medications.map(item => ({ ...item })),
    allergies: [...record.allergies], chronicConditions: [...record.chronicConditions],
    followupAdvice: record.followupAdvice, followupAt: record.followupAt,
  }
}

export function mayReviseMedicalRecord(record: MedicalRecordHeader | undefined, doctorId: string | undefined, administrator: boolean) {
  return !administrator && record?.status === 'SUBMITTED' && !!doctorId && record.doctorId === doctorId
}

export const medicalRecords = {
  draft: (appointmentId: string) =>
    api.get('/staff/appointments/{appointmentId}/medical-draft', { pathParams: { appointmentId } }),
  save: (appointmentId: string, body: MedicalDraftSaveInput) =>
    api.write('PUT', '/staff/appointments/{appointmentId}/medical-draft', body, { pathParams: { appointmentId } }),
  complete: (appointmentId: string, body: MedicalCompleteInput, operation: Operation) =>
    api.write('POST', '/staff/appointments/{appointmentId}/complete', body, { pathParams: { appointmentId }, operation }),
  upload: (file: File, operation: Operation) => api.upload(file, 'MEDICAL', operation),
  list: (petId: string, page: number) =>
    api.get('/staff/pets/{petId}/medical-records', { pathParams: { petId }, params: { page, pageSize: 20 } }),
  detail: (recordId: string) => api.get('/medical-records/{recordId}', { pathParams: { recordId } }),
  versions: (recordId: string, page: number) =>
    api.get('/medical-records/{recordId}/versions', { pathParams: { recordId }, params: { page, pageSize: 20 } }),
  revise: (recordId: string, body: MedicalRevisionInput, operation: Operation) =>
    api.write('POST', '/staff/medical-records/{recordId}/revisions', body, { pathParams: { recordId }, operation }),
  versionTicket: (fileId: string, versionId: string, operation: Operation) =>
    api.write('POST', '/files/{fileId}/download-ticket', { businessType: 'MEDICAL_VERSION', businessId: versionId }, {
      pathParams: { fileId }, operation,
    }),
}
