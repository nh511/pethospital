<script setup lang="ts">
import type { ApiError } from './client'

defineProps<{ error: ApiError; title?: string }>()
</script>

<template>
  <el-alert
    type="error"
    :closable="false"
    role="alert"
    :title="title ?? error.message"
    :description="[title ? error.message : '', error.traceId ? `请求编号 ${error.traceId}` : ''].filter(Boolean).join(' · ')"
  />
</template>
