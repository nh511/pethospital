<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { freshFileDownload } from '../api/personal'
import type { FileDownloadTicketInput } from '../generated/api-types'

const props = withDefaults(defineProps<{ fileId: string; businessType: NonNullable<FileDownloadTicketInput['businessType']>; businessId: string; label?: string; disabled?: boolean }>(), { label: '下载附件' })
const pending = ref(false)
const error = ref<ApiError>()
let disposed = false
const emit = defineEmits<{ busy: [value: boolean] }>()

async function download() {
  if (pending.value || props.disabled) return
  pending.value = true
  error.value = undefined
  emit('busy', true)
  const fileId = props.fileId
  try {
    const url = await freshFileDownload(fileId, props.businessType, props.businessId)
    if (disposed || props.fileId !== fileId) return
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.click()
  } catch (failure) { if (!disposed) error.value = failure as ApiError }
  finally { pending.value = false; if (!disposed) emit('busy', false) }
}
onUnmounted(() => { disposed = true })
</script>

<template>
  <button type="button" :disabled="pending || disabled" @click="download">{{ label }}</button>
  <ApiErrorNotice v-if="error" :error="error" />
</template>
