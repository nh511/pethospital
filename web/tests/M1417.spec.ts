import { describe, expect, it, vi } from 'vitest'
import { api, createApiClient } from '../src/api/client'
import { freshFileDownload } from '../src/api/personal'

describe('M14-17 personal files', () => {
  it('forwards real upload progress and cancellation while retaining the purpose and idempotency key', async () => {
    const onProgress = vi.fn()
    const controller = new AbortController()
    const client = createApiClient({ adapter: async config => {
      expect(config.signal).toBe(controller.signal)
      expect(config.headers['Idempotency-Key']).toBe('fixture-upload-operation')
      expect((config.data as FormData).get('purpose')).toBe('AVATAR')
      config.onUploadProgress?.({ loaded: 3, total: 6, bytes: 3, lengthComputable: true })
      return { status: 201, statusText: 'Created', headers: {}, config,
        data: { code: 'OK', data: { id: '31', purpose: 'AVATAR', status: 'READY', sizeBytes: '6', mimeType: 'image/png', originalName: 'fixture.png' } } }
    } })
    const file = await client.upload(new File(['fixture'], 'fixture.png', { type: 'image/png' }), 'AVATAR', { key: 'fixture-upload-operation' },
      { signal: controller.signal, onUploadProgress: onProgress })
    expect(file.id).toBe('31')
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ loaded: 3, total: 6 }))
  })

  it('requests new authorization on every download click instead of retaining a previously expired ticket', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    const write = vi.spyOn(api, 'write')
      .mockResolvedValueOnce({ url: 'https://example.org/expired', expiresAt: new Date(0).toISOString() } as never)
      .mockResolvedValueOnce({ url: 'https://example.org/fresh-one', expiresAt } as never)
      .mockResolvedValueOnce({ url: 'https://example.org/fresh-two', expiresAt } as never)
      .mockResolvedValueOnce({ url: 'javascript:alert(1)', expiresAt } as never)
    try {
      expect(await freshFileDownload('31', 'USER_AVATAR', '1')).toBe('https://example.org/fresh-one')
      expect(await freshFileDownload('31', 'USER_AVATAR', '1')).toBe('https://example.org/fresh-two')
      expect(write).toHaveBeenCalledTimes(3)
      expect(write.mock.calls[0][3]?.operation?.key).not.toBe(write.mock.calls[1][3]?.operation?.key)
      expect(write.mock.calls[1][2]).toEqual({ businessType: 'USER_AVATAR', businessId: '1' })
      await expect(freshFileDownload('31', 'USER_AVATAR', '1')).rejects.toMatchObject({ code: 'INVALID_DOWNLOAD_URL' })
    } finally { write.mockRestore() }
  })
})
