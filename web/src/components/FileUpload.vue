<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { api, ApiError, createWriteOperation } from '../api/client'
import type { FileUploadForm, FileView } from '../generated/api-types'

const props = withDefaults(defineProps<{
  purpose: FileUploadForm['purpose']; label: string; buttonLabel?: string; disabled?: boolean; accept?: string
}>(), { buttonLabel: '上传文件', accept: 'application/pdf,image/png,image/jpeg' })
const emit = defineEmits<{ uploaded: [file: FileView]; busy: [value: boolean]; selected: [value: boolean] }>()
const input = ref<HTMLInputElement>()
const file = ref<File>()
const pending = ref(false)
const progress = ref<number>()
const error = ref<ApiError>()
let operation: ReturnType<typeof createWriteOperation> | undefined
let controller: AbortController | undefined
let disposed = false

function select(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  operation = undefined
  progress.value = undefined
  error.value = undefined
  emit('selected', !!file.value)
}
async function upload() {
  if (!file.value || pending.value || props.disabled) return
  pending.value = true
  error.value = undefined
  progress.value = undefined
  emit('busy', true)
  controller = new AbortController()
  try {
    const uploaded = await api.upload(file.value, props.purpose, operation ??= createWriteOperation(), {
      signal: controller.signal,
      onUploadProgress: value => {
        if (!disposed && value.total) progress.value = Math.min(99, Math.floor(value.loaded / value.total * 100))
      },
    })
    if (disposed) return
    if (uploaded.status !== 'READY') throw new ApiError(422, 'FILE_NOT_READY', '文件尚未通过校验，请重新选择后上传')
    progress.value = 100
    file.value = undefined
    if (input.value) input.value.value = ''
    emit('selected', false)
    emit('uploaded', uploaded)
  } catch (failure) { if (!disposed) error.value = failure as ApiError }
  finally {
    pending.value = false
    if (!disposed) emit('busy', false)
  }
}
onUnmounted(() => { disposed = true; controller?.abort() })
</script>

<template>
  <div :aria-busy="pending">
    <label>{{ label }}<input ref="input" type="file" :accept="accept" :disabled="pending || disabled" @change="select"></label>
    <button type="button" :disabled="!file || pending || disabled" @click="upload">{{ buttonLabel }}</button>
    <progress v-if="pending" :value="progress" max="100" aria-label="上传进度" />
    <p v-if="pending" role="status">{{ progress === 99 ? '上传完成，正在校验文件。' : '正在上传文件。' }}</p>
    <ApiErrorNotice v-if="error" :error="error" />
  </div>
</template>

<style scoped>
label { display: grid; gap: .4rem; margin: .8rem 0; } button { padding: .5rem .8rem; margin-bottom: .5rem; }
progress { display: block; width: 100%; max-width: 24rem; }
</style>
