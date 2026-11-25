import { api, createWriteOperation } from './client'
import type { AppointmentReadSummary, AppointmentStatus } from '../generated/api-types'

export const appointmentStatuses: Record<AppointmentStatus, string> = {
  PENDING: '待确认', CONFIRMED: '已确认', IN_CONSULTATION: '诊疗中', COMPLETED: '已完成',
  REJECTED: '已拒绝', CANCELLED: '已取消', NO_SHOW: '爽约',
}

export const appointmentActions = {
  CONFIRM: { label: '确认预约', route: '/staff/appointments/{appointmentId}/confirm', reason: false },
  REJECT: { label: '拒绝预约', route: '/staff/appointments/{appointmentId}/reject', reason: true },
  CANCEL: { label: '取消预约', route: '/staff/appointments/{appointmentId}/cancel', reason: true },
  START: { label: '开始诊疗', route: '/staff/appointments/{appointmentId}/start', reason: false },
  MARK_NO_SHOW: { label: '标记爽约', route: '/staff/appointments/{appointmentId}/no-show', reason: true },
} as const

export type AppointmentAction = keyof typeof appointmentActions

export function supportedActions(summary: AppointmentReadSummary) {
  return summary.allowedActions.filter((action): action is AppointmentAction => Object.hasOwn(appointmentActions, action))
}

export const staffAppointments = {
  list: (page: number, status?: AppointmentStatus, date?: string) =>
    api.get('/staff/appointments', { params: { page, pageSize: 20, status, date } }),
  detail: (appointmentId: string) =>
    api.get('/staff/appointments/{appointmentId}', { pathParams: { appointmentId } }),
  act: (appointmentId: string, action: AppointmentAction, version: number, reason: string, operation: ReturnType<typeof createWriteOperation>) => {
    const config = appointmentActions[action]
    return api.write('POST', config.route, config.reason ? { version, reason } : { version }, {
      pathParams: { appointmentId }, operation,
    })
  },
}
