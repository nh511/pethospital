<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { ApiError } from '../api/client'
import { session } from '../session'
import { workspacePath } from '../staff-access'

const route = useRoute()
const router = useRouter()
const username = ref('')
const password = ref('')
const pending = ref(false)
const error = ref<ApiError>()

async function submit() {
  if (pending.value || !username.value.trim() || !password.value) return
  error.value = undefined
  pending.value = true
  try {
    await session.login({ username: username.value.trim(), password: password.value })
    const next = route.query.next
    await router.replace(typeof next === 'string' && /^\/(doctor|admin)(\/[-\w]+)*$/.test(next.split(/[?#]/, 1)[0])
      ? next : workspacePath(session))
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    password.value = ''
    pending.value = false
  }
}
</script>

<template>
  <main class="login-view">
    <form class="login-form" @submit.prevent="submit">
      <h1>宠物医院工作台</h1>
      <label for="username">账号</label>
      <input id="username" v-model="username" autocomplete="username" required>
      <label for="password">密码</label>
      <input id="password" v-model="password" type="password" autocomplete="current-password" required>
      <ApiErrorNotice v-if="error" :error="error" />
      <button type="submit" :disabled="pending">{{ pending ? '正在登录' : '登录' }}</button>
    </form>
  </main>
</template>

<style scoped>
.login-view { display: grid; min-height: 100vh; place-items: center; padding: 1rem; box-sizing: border-box; }
.login-form { width: min(24rem, 100%); display: grid; gap: .75rem; background: white; border: 1px solid #dce6df; border-radius: 1rem; padding: 2rem; box-sizing: border-box; }
h1 { margin: 0 0 1rem; font-size: 1.7rem; }
input, button { padding: .7rem .85rem; font: inherit; border: 1px solid #a5b5ac; border-radius: .5rem; }
button { background: #215e49; color: white; cursor: pointer; margin-top: .5rem; }
button:disabled { opacity: .65; cursor: wait; }
</style>
