import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, createWriteOperation } from '../src/api/client'
import { staffAppointments, supportedActions } from '../src/api/staff-appointments'
import type { AppointmentReadSummary } from '../src/generated/api-types'

const appointment: AppointmentReadSummary = {
  id: '140304', appointmentNo: 'APT-FIXTURE', doctorId: '140301', doctorName: '测试医生', petId: '140302',
  petName: '测试宠物', status: 'PENDING', scheduledStartAt: '2035-01-01T09:00:00Z',
  scheduledEndAt: '2035-01-01T09:30:00Z', confirmDeadlineAt: '2034-12-31T09:00:00Z',
  createdAt: '2026-11-13T09:00:00Z', version: 2, allowedActions: ['CONFIRM', 'REJECT', 'CANCEL'],
}

describe('M14-06 appointment workspace requests', () => {
  it('uses staff-scoped list and detail and displays only supported server actions', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({} as never)
    try {
      await staffAppointments.list(2, 'PENDING', '2035-01-01')
      await staffAppointments.detail(appointment.id)
      expect(get.mock.calls).toEqual([
        ['/staff/appointments', { params: { page: 2, pageSize: 20, status: 'PENDING', date: '2035-01-01' } }],
        ['/staff/appointments/{appointmentId}', { pathParams: { appointmentId: appointment.id } }],
      ])
      expect(supportedActions(appointment)).toEqual(['CONFIRM', 'REJECT', 'CANCEL'])
      expect(supportedActions({ ...appointment, allowedActions: ['COMPLETE'] })).toEqual([])
      expect(supportedActions({ ...appointment, allowedActions: [] })).toEqual([])
    } finally {
      get.mockRestore()
    }
  })

  it('sends version and only the reason expected by the action and exposes stale writes', async () => {
    const write = vi.spyOn(api, 'write')
      .mockResolvedValueOnce({ id: appointment.id, status: 'CONFIRMED', version: 3 } as never)
      .mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', '预约已更新'))
    try {
      const confirm = createWriteOperation()
      const cancel = createWriteOperation()
      await staffAppointments.act(appointment.id, 'CONFIRM', 2, 'ignored', confirm)
      await expect(staffAppointments.act(appointment.id, 'CANCEL', 3, '测试原因', cancel))
        .rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' })
      expect(write.mock.calls).toEqual([
        ['POST', '/staff/appointments/{appointmentId}/confirm', { version: 2 },
          { pathParams: { appointmentId: appointment.id }, operation: confirm }],
        ['POST', '/staff/appointments/{appointmentId}/cancel', { version: 3, reason: '测试原因' },
          { pathParams: { appointmentId: appointment.id }, operation: cancel }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
