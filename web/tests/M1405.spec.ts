import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, createWriteOperation } from '../src/api/client'
import { doctors, shanghaiDateTime } from '../src/api/doctors'

describe('M14-05 doctor profile and scheduling', () => {
  it('sends doctor lifecycle changes with the current version, reason and independent idempotency keys', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const disable = createWriteOperation()
      const enable = createWriteOperation()
      await doctors.disable('140301', 2, '停用测试原因', disable)
      await doctors.enable('140301', 3, enable)
      expect(write.mock.calls).toEqual([
        ['POST', '/admin/doctors/{doctorId}/disable', { version: 2, reason: '停用测试原因' }, { pathParams: { doctorId: '140301' }, operation: disable }],
        ['POST', '/admin/doctors/{doctorId}/enable', { version: 3 }, { pathParams: { doctorId: '140301' }, operation: enable }],
      ])
    } finally { write.mockRestore() }
  })
  it('keeps self profile requests scoped and serializes Shanghai wall time with an explicit offset', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({} as never)
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      await doctors.self()
      await doctors.updateSelf({ introduction: '测试介绍', version: 1 })
      await doctors.slots('140301', '2035-01-01', '2035-01-01')
      const operation = createWriteOperation()
      const body = {
        doctorId: '140301', date: '2035-01-01', capacity: 2,
        startAt: shanghaiDateTime('2035-01-01', '09:00'), endAt: shanghaiDateTime('2035-01-01', '09:30'),
      }
      await doctors.createSlot(body, operation)
      expect(get.mock.calls).toEqual([
        ['/staff/doctor-profile'],
        ['/staff/slots', { params: { doctorId: '140301', fromDate: '2035-01-01', toDate: '2035-01-01' } }],
      ])
      expect(body.startAt).toBe('2035-01-01T09:00:00+08:00')
      expect(write.mock.calls).toEqual([
        ['PATCH', '/staff/doctor-profile', { introduction: '测试介绍', version: 1 }],
        ['POST', '/staff/slots', body, { operation }],
      ])
    } finally {
      get.mockRestore()
      write.mockRestore()
    }
  })

  it('uses a multipart upload and requests a ticket bound to the doctor', async () => {
    const upload = vi.spyOn(api, 'upload').mockResolvedValue({} as never)
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const file = new File(['fixture'], 'qualification.png', { type: 'image/png' })
      const operation = createWriteOperation()
      await doctors.uploadQualification(file, operation)
      await doctors.qualificationTicket('1302', '140301', operation)
      expect(upload).toHaveBeenCalledWith(file, 'QUALIFICATION', operation)
      expect(write).toHaveBeenCalledWith('POST', '/files/{fileId}/download-ticket', {
        businessType: 'QUALIFICATION', businessId: '140301',
      }, { pathParams: { fileId: '1302' }, operation })
    } finally {
      upload.mockRestore()
      write.mockRestore()
    }
  })

  it('keeps the server capacity error and sends close with version and reason', async () => {
    const write = vi.spyOn(api, 'write')
      .mockRejectedValueOnce(new ApiError(409, 'CAPACITY_BELOW_OCCUPIED', '容量不能低于已占用名额'))
      .mockResolvedValueOnce({ status: 'CLOSED', occupiedCount: 2, capacity: 2 } as never)
    try {
      await expect(doctors.capacity('140303', 1, 0)).rejects.toMatchObject({ code: 'CAPACITY_BELOW_OCCUPIED' })
      const operation = createWriteOperation()
      await expect(doctors.close('140303', 0, '排班调整', operation)).resolves.toMatchObject({
        status: 'CLOSED', occupiedCount: 2,
      })
      expect(write.mock.calls).toEqual([
        ['PATCH', '/staff/slots/{slotId}', { capacity: 1, version: 0 }, { pathParams: { slotId: '140303' } }],
        ['POST', '/staff/slots/{slotId}/close', { version: 0, reason: '排班调整' }, { pathParams: { slotId: '140303' }, operation }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
