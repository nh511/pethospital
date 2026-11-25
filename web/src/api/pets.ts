import { api } from './client'
import type { AdminPetPatchInput } from '../generated/api-types'

const pagination = (page: number) => ({ page, pageSize: 20 })

export const staffPets = {
  list: (page: number) => api.get('/staff/pets', { params: pagination(page) }),
  detail: (petId: string) => api.get('/staff/pets/{petId}', { pathParams: { petId } }),
  logs: (petId: string, page: number) => api.get('/staff/pets/{petId}/health-logs', {
    pathParams: { petId }, params: pagination(page),
  }),
}

export const adminPets = {
  list: (page: number) => api.get('/admin/pets', { params: pagination(page) }),
  detail: (petId: string) => api.get('/admin/pets/{petId}', { pathParams: { petId } }),
  logs: (petId: string, page: number) => api.get('/admin/pets/{petId}/health-logs', {
    pathParams: { petId }, params: pagination(page),
  }),
  correct: (petId: string, body: AdminPetPatchInput) =>
    api.write('PATCH', '/admin/pets/{petId}', body, { pathParams: { petId } }),
}
