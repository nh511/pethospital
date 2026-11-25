import { api, createWriteOperation } from './client'
import type { AdminDoctorCreateInput, AdminDoctorPatchInput, SlotCreateInput, StaffDoctorPatchInput } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>

export const doctors = {
  list: (page = 1) => api.get('/admin/doctors', { params: { page, pageSize: 100 } }),
  self: () => api.get('/staff/doctor-profile'),
  updateSelf: (body: StaffDoctorPatchInput) => api.write('PATCH', '/staff/doctor-profile', body),
  create: (body: AdminDoctorCreateInput, operation: Operation) => api.write('POST', '/admin/doctors', body, { operation }),
  update: (doctorId: string, body: AdminDoctorPatchInput) =>
    api.write('PATCH', '/admin/doctors/{doctorId}', body, { pathParams: { doctorId } }),
  disable: (doctorId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/admin/doctors/{doctorId}/disable', { version, reason }, { pathParams: { doctorId }, operation }),
  enable: (doctorId: string, version: number, operation: Operation) =>
    api.write('POST', '/admin/doctors/{doctorId}/enable', { version }, { pathParams: { doctorId }, operation }),
  slots: (doctorId: string, fromDate: string, toDate: string) =>
    api.get('/staff/slots', { params: { doctorId, fromDate, toDate } }),
  createSlot: (body: SlotCreateInput, operation: Operation) =>
    api.write('POST', '/staff/slots', body, { operation }),
  capacity: (slotId: string, capacity: number, version: number) =>
    api.write('PATCH', '/staff/slots/{slotId}', { capacity, version }, { pathParams: { slotId } }),
  close: (slotId: string, version: number, reason: string, operation: Operation) =>
    api.write('POST', '/staff/slots/{slotId}/close', { version, reason }, { pathParams: { slotId }, operation }),
  open: (slotId: string, version: number, operation: Operation) =>
    api.write('POST', '/staff/slots/{slotId}/open', { version }, { pathParams: { slotId }, operation }),
  uploadQualification: (file: File, operation: Operation) => api.upload(file, 'QUALIFICATION', operation),
  qualificationTicket: (fileId: string, doctorId: string, operation: Operation) =>
    api.write('POST', '/files/{fileId}/download-ticket', { businessType: 'QUALIFICATION', businessId: doctorId }, {
      pathParams: { fileId }, operation,
    }),
}

export function shanghaiDateTime(date: string, time: string) {
  return `${date}T${time}:00+08:00`
}
