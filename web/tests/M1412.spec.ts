import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, createWriteOperation } from '../src/api/client'
import { healthGuides } from '../src/api/health-guides'

describe('M14-12 guide operations', () => {
  it('uses the editor version and preserves write conflicts without replaying requests', async () => {
    const patch = { version: 4, body: '<p>测试正文</p>' }
    const write = vi.spyOn(api, 'write')
      .mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', '指南已更新'))
      .mockResolvedValue({} as never)
    try {
      await expect(healthGuides.edit('11', patch)).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' })
      const publish = createWriteOperation()
      const offline = createWriteOperation()
      await healthGuides.publish('11', 5, publish)
      await healthGuides.offline('11', 6, '修订来源', offline)
      expect(write.mock.calls).toEqual([
        ['PATCH', '/staff/health/guides/{guideId}', patch, { pathParams: { guideId: '11' } }],
        ['POST', '/staff/health/guides/{guideId}/publish', { version: 5 }, { pathParams: { guideId: '11' }, operation: publish }],
        ['POST', '/staff/health/guides/{guideId}/offline', { version: 6, reason: '修订来源' }, { pathParams: { guideId: '11' }, operation: offline }],
      ])
    } finally {
      write.mockRestore()
    }
  })

  it('uploads a GUIDE cover using the selected file and stable operation key', async () => {
    const upload = vi.spyOn(api, 'upload').mockRejectedValue(new ApiError(503, 'STORAGE_UNAVAILABLE', '存储暂不可用'))
    try {
      const cover = new File(['test'], 'guide.png', { type: 'image/png' })
      const key = createWriteOperation()
      await expect(healthGuides.uploadCover(cover, key)).rejects.toMatchObject({ status: 503 })
      expect(upload).toHaveBeenCalledExactlyOnceWith(cover, 'GUIDE', key)
    } finally {
      upload.mockRestore()
    }
  })
})
