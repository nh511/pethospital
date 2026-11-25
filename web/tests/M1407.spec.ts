import { describe, expect, it, vi } from 'vitest'
import { appointmentChanges, changeActions, displayChangeStatus, mayPropose } from '../src/api/appointment-changes'
import { api, ApiError, createWriteOperation } from '../src/api/client'
import type { AppointmentChangeHistoryItem, AppointmentReadSummary } from '../src/generated/api-types'

const now = Date.parse('2026-11-18T04:00:00Z')
const request: AppointmentChangeHistoryItem = {
  id: '41', appointmentId: '21', proposerType: 'USER', oldSlotId: '1', newSlotId: '2',
  oldStartAt: '2026-11-19T08:00:00Z', newStartAt: '2026-11-19T09:00:00Z',
  expiresAt: '2026-11-18T05:00:00Z', status: 'OPEN', reason: '时间调整',
  respondedAt: null, responseReason: null, version: 2, createdAt: '2026-11-18T03:00:00Z',
}
const appointment: AppointmentReadSummary = {
  id: '21', appointmentNo: 'APT-FIXTURE', doctorId: '5', doctorName: '测试医生',
  petId: '7', petName: '测试宠物', status: 'PENDING', scheduledStartAt: request.oldStartAt,
  scheduledEndAt: '2026-11-19T08:30:00Z', confirmDeadlineAt: request.expiresAt,
  createdAt: request.createdAt, version: 4, allowedActions: [],
}

describe('M14-07 appointment changes', () => {
  it('shows actions according to initiating party and closes the UI at the expiry boundary', () => {
    expect(changeActions(request, true, now)).toEqual(['accept', 'reject'])
    expect(changeActions({ ...request, proposerType: 'DOCTOR' }, true, now)).toEqual(['withdraw'])
    expect(changeActions(request, false, now)).toEqual([])
    expect(changeActions(request, true, Date.parse(request.expiresAt))).toEqual([])
    expect(displayChangeStatus(request, Date.parse(request.expiresAt))).toBe('EXPIRED')
    expect(displayChangeStatus({ ...request, status: 'ACCEPTED' }, Date.parse(request.expiresAt))).toBe('ACCEPTED')
    expect(mayPropose(appointment, true, now)).toBe(true)
    expect(mayPropose(appointment, true, Date.parse(request.expiresAt))).toBe(false)
    expect(mayPropose({ ...appointment, status: 'CANCELLED' }, true, now)).toBe(false)
  })

  it('keeps appointment and change versions distinct and propagates slot conflicts', async () => {
    const write = vi.spyOn(api, 'write').mockResolvedValue({} as never)
    try {
      const propose = createWriteOperation()
      const accept = createWriteOperation()
      const body = { version: appointment.version, newSlotId: '2', reason: '时间调整' }
      await appointmentChanges.create(appointment.id, body, propose)
      write.mockRejectedValueOnce(new ApiError(409, 'SLOT_FULL', '目标时段已满'))
      await expect(appointmentChanges.respond(request.id, 'accept', request.version, '', accept))
        .rejects.toMatchObject({ status: 409, code: 'SLOT_FULL' })
      expect(write.mock.calls).toEqual([
        ['POST', '/staff/appointments/{appointmentId}/change-requests', body,
          { pathParams: { appointmentId: appointment.id }, operation: propose }],
        ['POST', '/change-requests/{changeRequestId}/accept', { version: request.version },
          { pathParams: { changeRequestId: request.id }, operation: accept }],
      ])
    } finally {
      write.mockRestore()
    }
  })
})
