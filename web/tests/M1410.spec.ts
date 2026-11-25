import { describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../src/api/client'
import { medicalRecords } from '../src/api/medical-records'
import { adminPets, staffPets } from '../src/api/pets'

describe('M14-10 pet workspace contracts', () => {
  it('loads doctor data only from server-authorized pet endpoints', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({} as never)
    try {
      await staffPets.list(1)
      await staffPets.detail('25')
      await staffPets.logs('25', 2)
      await medicalRecords.list('25', 1)
      expect(get.mock.calls).toEqual([
        ['/staff/pets', { params: { page: 1, pageSize: 20 } }],
        ['/staff/pets/{petId}', { pathParams: { petId: '25' } }],
        ['/staff/pets/{petId}/health-logs', { pathParams: { petId: '25' }, params: { page: 2, pageSize: 20 } }],
        ['/staff/pets/{petId}/medical-records', { pathParams: { petId: '25' }, params: { page: 1, pageSize: 20 } }],
      ])
    } finally {
      get.mockRestore()
    }
  })

  it('uses separate admin summary, correction and audit routes, preserving a version conflict', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({} as never)
    const write = vi.spyOn(api, 'write').mockRejectedValue(new ApiError(409, 'VERSION_CONFLICT', '宠物资料已更新'))
    try {
      const correction = { name: '更正名称', speciesCode: 'CAT', sex: 'UNKNOWN', neutered: 'UNKNOWN',
        reason: '登记笔误', version: 2 } as const
      await adminPets.list(1)
      await adminPets.detail('25')
      await adminPets.logs('25', 1)
      await expect(adminPets.correct('25', correction)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      expect(get.mock.calls.map(([path]) => path)).toEqual(['/admin/pets', '/admin/pets/{petId}', '/admin/pets/{petId}/health-logs'])
      expect(write).toHaveBeenCalledExactlyOnceWith('PATCH', '/admin/pets/{petId}', correction, { pathParams: { petId: '25' } })
    } finally {
      get.mockRestore()
      write.mockRestore()
    }
  })
})
