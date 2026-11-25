<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { api, type ApiError } from '../api/client'
import { personal } from '../api/personal'
import type { UserSelfView } from '../generated/api-types'
import FileUpload from '../components/FileUpload.vue'
import AuthorizedFileButton from '../components/AuthorizedFileButton.vue'
import { session } from '../session'

const router = useRouter()
const profile = ref<UserSelfView>()
const displayName = ref('')
const phone = ref('')
const avatarFileId = ref<string>()
const avatarSelected = ref(false)
const fileBusy = ref(false)
const pending = ref(false)
const stale = ref(false)
const error = ref<ApiError>()
const notice = ref('')
const oldPassword = ref('')
const newPassword = ref('')
const confirmation = ref('')
const busy = computed(() => pending.value || fileBusy.value)
const passwordError = computed(() => {
  if (!newPassword.value) return ''
  if (newPassword.value.length < 8 || new TextEncoder().encode(newPassword.value).length > 72) return '新密码需至少 8 个字符且不超过 72 个 UTF-8 字节'
  if (newPassword.value === oldPassword.value) return '新密码需与原密码不同'
  if (newPassword.value !== confirmation.value) return '两次输入的新密码不一致'
  return ''
})
async function run(task: () => Promise<void>) {
  if (busy.value) return
  pending.value = true
  error.value = undefined
  notice.value = ''
  try { await task() } catch (failure) {
    const problem = failure as ApiError
    if (problem.code === 'VERSION_CONFLICT') stale.value = true
    error.value = problem
  } finally { pending.value = false }
}
function apply(value: UserSelfView) {
  profile.value = value
  displayName.value = value.displayName
  phone.value = ''
  avatarFileId.value = undefined
  stale.value = false
}
function save() {
  const current = profile.value
  if (!current || stale.value || avatarSelected.value) return
  return run(async () => {
    const updated = await personal.editProfile({ version: current.version, displayName: displayName.value.trim(),
      phone: phone.value.trim() || undefined, avatarFileId: avatarFileId.value })
    apply(updated)
    await session.reload()
    notice.value = '个人资料已保存。'
  })
}
function changePassword() {
  if (!oldPassword.value || !newPassword.value || passwordError.value) return
  return run(async () => {
    await personal.changePassword(oldPassword.value, newPassword.value)
    oldPassword.value = newPassword.value = confirmation.value = ''
    api.forgetSession()
    await router.replace({ path: '/login', query: { passwordChanged: 'true' } })
  })
}
onMounted(() => run(async () => apply(await personal.profile())))
onUnmounted(() => { oldPassword.value = newPassword.value = confirmation.value = ''; phone.value = '' })
</script>

<template>
  <div class="profile" :aria-busy="busy">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section v-if="profile" aria-label="个人资料">
      <h2>个人资料</h2>
      <form @submit.prevent="save">
        <fieldset :disabled="busy || stale">
          <label>显示名称<input v-model="displayName" required maxlength="64" autocomplete="nickname"></label>
          <p>当前手机号 {{ profile.phoneMasked || '尚未设置' }}</p>
          <label>新手机号<input v-model="phone" type="tel" minlength="7" maxlength="32" autocomplete="tel" placeholder="填写新号码时更新"></label>
          <FileUpload purpose="AVATAR" label="头像图片" button-label="上传头像" accept="image/png,image/jpeg" :disabled="pending || stale"
            @selected="avatarSelected = $event" @busy="fileBusy = $event" @uploaded="avatarFileId = $event.id" />
          <p v-if="avatarFileId" role="status">头像已上传，保存资料后生效。</p>
          <button type="submit" :disabled="avatarSelected">保存个人资料</button>
        </fieldset>
      </form>
      <AuthorizedFileButton v-if="profile.avatarFileId" :file-id="profile.avatarFileId" business-type="USER_AVATAR" :business-id="profile.id" label="下载当前头像" :disabled="busy" />
      <p v-if="stale" role="alert">资料版本已变化，请重新载入后核对输入。</p>
      <button type="button" :disabled="busy" @click="run(async () => apply(await personal.profile()))">重新载入个人资料</button>
    </section>
    <section aria-label="修改密码">
      <h2>修改密码</h2>
      <form @submit.prevent="changePassword">
        <fieldset :disabled="busy">
          <label>原密码<input v-model="oldPassword" type="password" maxlength="72" autocomplete="current-password" required></label>
          <label>新密码<input v-model="newPassword" type="password" minlength="8" maxlength="72" autocomplete="new-password" required></label>
          <label>确认新密码<input v-model="confirmation" type="password" minlength="8" maxlength="72" autocomplete="new-password" required></label>
          <p v-if="passwordError" role="alert">{{ passwordError }}</p>
          <p>修改成功后需要重新登录。</p>
          <button type="submit" :disabled="!!passwordError">确认修改密码</button>
        </fieldset>
      </form>
    </section>
  </div>
</template>

<style scoped>
.profile { max-width: 55rem; } section { margin-bottom: 2rem; } label { display: grid; gap: .4rem; margin: .8rem 0; }
input { font: inherit; padding: .55rem; } fieldset { border: 1px solid #d2ded6; padding: 1rem; }
button { padding: .5rem .8rem; margin: .5rem 0; } button:disabled { opacity: .55; }
</style>
