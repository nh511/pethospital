<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ApiErrorNotice from './api/ApiErrorNotice.vue'
import { api, ApiError } from './api/client'

const state = ref('正在连接后端')
const hospital = ref('')
const error = ref<ApiError>()
onMounted(async () => {
  try {
    hospital.value = (await api.get('/hospital', { authenticated: false, retry: true })).name
    state.value = '后端连接正常'
  } catch (failure) {
    error.value = failure as ApiError
  }
})
</script>
<template><main><header><span>✚ 宠物医疗</span><RouterLink to="/login">医生 · 管理员工作台</RouterLink></header><section><h1>{{ hospital || '宠物医院工作台' }}</h1><ApiErrorNotice v-if="error" :error="error" title="无法读取后端医院信息"/><el-alert v-else :title="state" :closable="false" type="info"/><p class="hint">当前为工程基础页面。请从工作台登录。</p></section></main></template>
<style scoped>
header{padding:24px 5%;display:flex;justify-content:space-between;border-bottom:1px solid #dce6df;background:#fff}header span{font-weight:700;font-size:22px}a{color:#245c48}section{max-width:850px;margin:80px auto;background:white;padding:48px;border-radius:16px;border:1px solid #e1e9e4}h1{font-size:38px;margin:14px 0}p{line-height:1.8;color:#607268}.hint{font-size:14px;margin-top:24px}
</style>

