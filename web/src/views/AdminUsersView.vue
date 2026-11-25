<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { adminUsers } from '../api/admin-users'
import { createWriteOperation, type ApiError } from '../api/client'
import type { AdminUserPageData, AdminUserView } from '../generated/api-types'
import { session } from '../session'

type Mode = 'create' | 'edit' | 'disable' | 'enable' | 'reset'
const labels: Record<Mode, string> = { create: '开通账号', edit: '纠正资料', disable: '停用', enable: '启用', reset: '重置密码' }
const roleLabels = { USER: '主人', DOCTOR: '医生', ADMIN: '管理员' }
const data = ref<AdminUserPageData>()
const account = ref<AdminUserView>()
const mode = ref<Mode>()
const error = ref<ApiError>()
const busy = ref(false)
const canManage = computed(() => session.can('admin:users:manage'))
const username = ref('')
const displayName = ref('')
const phone = ref('')
const password = ref('')
const reason = ref('')
const role = ref<'DOCTOR' | 'ADMIN'>('DOCTOR')
let operation: ReturnType<typeof createWriteOperation> | undefined

const blocked = computed(() => error.value?.code === 'UNFINISHED_APPOINTMENTS' ? error.value.data : undefined)
const pageCount = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / (data.value?.pageSize ?? 20))))

async function load(page = 1) {
  data.value = await adminUsers.list(page)
}

async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  try {
    await action()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}

onMounted(() => run(load))

function clearForm() {
  mode.value = undefined
  operation = undefined
  username.value = ''
  displayName.value = ''
  phone.value = ''
  password.value = ''
  reason.value = ''
  role.value = 'DOCTOR'
}

function open(next: Mode) {
  if (!canManage.value) return
  clearForm()
  error.value = undefined
  mode.value = next
  if (next === 'edit' && account.value) {
    username.value = account.value.username ?? ''
    displayName.value = account.value.displayName
  }
}

function detail(userId: string) {
  return run(async () => {
    clearForm()
    account.value = await adminUsers.detail(userId)
  })
}

function submit() {
  if (!canManage.value || !mode.value) return
  return run(async () => {
    const editing = mode.value
    const current = account.value
    if (editing === 'create') {
      account.value = await adminUsers.create({
        username: username.value.trim(), displayName: displayName.value.trim(),
        phone: phone.value.trim() || undefined, initialPassword: password.value, roleCode: role.value,
      })
    } else if (current && editing === 'edit') {
      account.value = await adminUsers.update(current.id, {
        version: current.version, username: username.value.trim() || undefined,
        displayName: displayName.value.trim(), phone: phone.value.trim() || undefined,
      })
    } else if (current) {
      operation ??= createWriteOperation()
      const { id, version } = current
      const result = editing === 'disable' ? await adminUsers.disable(id, version, reason.value.trim(), operation)
        : editing === 'enable' ? await adminUsers.enable(id, version, operation)
        : await adminUsers.resetPassword(id, version, password.value, reason.value.trim(), operation)
      account.value = { ...current, status: result.status, version: result.version }
    }
    clearForm()
    await load(data.value?.page)
  })
}
</script>

<template>
  <section class="account-page" :aria-busy="busy">
    <div class="account-actions">
      <button v-if="canManage" type="button" :disabled="busy" @click="open('create')">开通账号</button>
    </div>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="typeof blocked?.pendingCount === 'number'" role="status">
      未处理预约 {{ blocked.pendingCount }} 笔
      <span v-if="typeof blocked.ownerPendingCount === 'number'">，主人预约 {{ blocked.ownerPendingCount }} 笔</span>
      <span v-if="typeof blocked.doctorPendingCount === 'number'">，医生预约 {{ blocked.doctorPendingCount }} 笔</span>
    </p>
    <div v-if="data?.items.length" class="table-wrap">
      <table>
        <caption>医院账号</caption>
        <thead><tr><th scope="col">姓名</th><th scope="col">账号</th><th scope="col">联系电话</th><th scope="col">角色</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
        <tbody>
          <tr v-for="item in data.items" :key="item.id">
            <td>{{ item.displayName }}</td><td>{{ item.username ?? '微信账号' }}</td>
            <td>{{ item.phoneMasked ?? '未填写' }}</td>
            <td>{{ item.roles.map(code => roleLabels[code]).join('、') }}</td>
            <td>{{ item.status === 'ACTIVE' ? '启用' : '停用' }}</td>
            <td><button type="button" :disabled="busy" :aria-label="`查看 ${item.displayName}`" @click="detail(item.id)">查看</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="data">暂无账号。</p>
    <nav v-if="data && pageCount > 1" class="account-actions" aria-label="账号列表分页">
      <button type="button" :disabled="busy || data.page <= 1" @click="run(() => load((data?.page ?? 1) - 1))">上一页</button>
      <span>{{ data.page }} / {{ pageCount }}</span>
      <button type="button" :disabled="busy || data.page >= pageCount" @click="run(() => load((data?.page ?? 1) + 1))">下一页</button>
    </nav>
    <section v-if="account" class="account-detail" aria-labelledby="account-detail-heading">
      <h2 id="account-detail-heading">{{ account.displayName }}</h2>
      <dl>
        <dt>账号</dt><dd>{{ account.username ?? '微信账号' }}</dd>
        <dt>联系电话</dt><dd>{{ account.phoneMasked ?? '未填写' }}</dd>
        <dt>状态</dt><dd>{{ account.status === 'ACTIVE' ? '启用' : '停用' }}</dd>
      </dl>
      <div v-if="canManage" class="account-actions">
        <button type="button" :disabled="busy" @click="open('edit')">纠正资料</button>
        <button type="button" :disabled="busy" @click="open(account.status === 'ACTIVE' ? 'disable' : 'enable')">
          {{ account.status === 'ACTIVE' ? '停用' : '启用' }}
        </button>
        <button type="button" :disabled="busy" @click="open('reset')">重置密码</button>
      </div>
    </section>
    <form v-if="mode && canManage" class="account-form" @submit.prevent="submit" @input="operation = undefined">
      <h2>{{ labels[mode] }}</h2>
      <template v-if="mode === 'create' || mode === 'edit'">
        <label>账号<input v-model="username" autocomplete="off" minlength="4" maxlength="64" pattern="[A-Za-z0-9._\-]+" :required="mode === 'create'"></label>
        <label>姓名<input v-model="displayName" required maxlength="64"></label>
        <label>{{ mode === 'edit' ? '新联系电话（可选）' : '联系电话（可选）' }}<input v-model="phone" type="tel" minlength="7" maxlength="32"></label>
      </template>
      <label v-if="mode === 'create'">角色<select v-model="role" @change="operation = undefined"><option value="DOCTOR">医生</option><option value="ADMIN">管理员</option></select></label>
      <label v-if="mode === 'create' || mode === 'reset'">{{ mode === 'reset' ? '临时密码' : '初始密码' }}
        <input v-model="password" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
      </label>
      <label v-if="mode === 'disable' || mode === 'reset'">原因<textarea v-model="reason" maxlength="500" required /></label>
      <p v-if="mode === 'enable'">确认启用 {{ account?.displayName }} 的账号？</p>
      <div class="account-actions">
        <button type="submit" :disabled="busy">确认{{ labels[mode] }}</button>
        <button type="button" :disabled="busy" @click="clearForm">取消</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.account-page { display: grid; gap: 1rem; }
.account-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; }
.table-wrap { overflow: auto; border: 1px solid #dce6df; border-radius: .65rem; background: white; }
table { width: 100%; border-collapse: collapse; text-align: left; white-space: nowrap; }
caption { text-align: left; padding: .8rem 1rem; font-weight: 600; }
th, td { padding: .65rem 1rem; border-top: 1px solid #e6eee9; }
th { background: #edf4f0; }
button, input, select, textarea { font: inherit; border: 1px solid #a5b5ac; border-radius: .4rem; padding: .45rem .75rem; background: white; color: #173d30; }
button:disabled { opacity: .55; }
.account-detail, .account-form { border: 1px solid #dce6df; border-radius: .65rem; padding: 1rem; background: white; }
.account-detail dl { display: grid; grid-template-columns: auto 1fr; gap: .4rem 1rem; }
.account-detail dd { margin: 0; }
.account-form { display: grid; gap: .75rem; max-width: 32rem; }
.account-form h2, .account-detail h2 { margin: 0; font-size: 1.15rem; }
label { display: grid; gap: .3rem; }
</style>
