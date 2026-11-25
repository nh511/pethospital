import { api, createWriteOperation } from './client'
import type { AppointmentChangeCreateInput, AppointmentChangeHistoryItem, AppointmentReadSummary } from '../generated/api-types'

type Operation = ReturnType<typeof createWriteOperation>
export type ChangeAction = 'accept' | 'reject' | 'withdraw'

export const changeLabels = {
  OPEN: '待处理', ACCEPTED: '已接受', REJECTED: '已拒绝', WITHDRAWN: '已撤回', EXPIRED: '已过期',
}

export function displayChangeStatus(item: AppointmentChangeHistoryItem, now: number) {
  return item.status === 'OPEN' && Date.parse(item.expiresAt) <= now ? 'EXPIRED' : item.status
}

export function changeActions(item: AppointmentChangeHistoryItem, canAct: boolean, now: number): ChangeAction[] {
  if (!canAct || displayChangeStatus(item, now) !== 'OPEN') return []
  return item.proposerType === 'DOCTOR' ? ['withdraw'] : ['accept', 'reject']
}

export function mayPropose(appointment: AppointmentReadSummary, canAct: boolean, now: number) {
  return canAct && (appointment.status === 'CONFIRMED' || appointment.status === 'PENDING')
    && Date.parse(appointment.scheduledStartAt) > now
    && (appointment.status === 'CONFIRMED' || Date.parse(appointment.confirmDeadlineAt) > now)
}

export const appointmentChanges = {
  list: (appointmentId: string, page: number) =>
    api.get('/staff/appointments/{appointmentId}/change-requests', { pathParams: { appointmentId }, params: { page, pageSize: 20 } }),
  create: (appointmentId: string, body: AppointmentChangeCreateInput, operation: Operation) =>
    api.write('POST', '/staff/appointments/{appointmentId}/change-requests', body, { pathParams: { appointmentId }, operation }),
  respond: (changeRequestId: string, action: ChangeAction, version: number, reason: string, operation: Operation) => {
    const options = { pathParams: { changeRequestId }, operation }
    if (action === 'accept') return api.write('POST', '/change-requests/{changeRequestId}/accept', { version }, options)
    if (action === 'withdraw') return api.write('POST', '/change-requests/{changeRequestId}/withdraw', { version }, options)
    return api.write('POST', '/change-requests/{changeRequestId}/reject', { version, reason }, options)
  },
}
