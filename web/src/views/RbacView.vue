<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { rbac } from '../api/rbac'
import type { AdminMenuView, RoleMenusView, RoleView, UserRolesView } from '../generated/api-types'
import { session } from '../session'

const roles = ref<RoleView[]>([])
const menus = ref<AdminMenuView[]>([])
const canManage = computed(() => session.can('admin:rbac:manage'))
const pending = ref(false)
const error = ref<ApiError>()
const saved = ref('')
const roleId = ref('')
const menuId = ref('')
const userId = ref('')
const roleMenus = ref<RoleMenusView>()
const userRoles = ref<UserRolesView>()
const selectedRole = computed(() => roles.value.find(role => role.id === roleId.value))
const menuRows = computed(() => flattenMenus(menus.value))
const selectedMenu = computed(() => menuRows.value.find(({ menu }) => menu.id === menuId.value)?.menu)
const roleCode = ref('')
const roleName = ref('')
const roleStatus = ref<'ACTIVE' | 'DISABLED'>('ACTIVE')
const menuName = ref('')
const parentId = ref('')
const permissionCode = ref('')
const kind = ref<'MENU' | 'BUTTON'>('MENU')
const routePath = ref('')
const sortNo = ref(0)
const menuStatus = ref<'ACTIVE' | 'DISABLED'>('ACTIVE')

function flattenMenus(nodes: AdminMenuView[], depth = 0): { menu: AdminMenuView; depth: number }[] {
  return nodes.flatMap(menu => [{ menu, depth }, ...flattenMenus(menu.children, depth + 1)])
}

async function run(action: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  saved.value = ''
  try {
    await action()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    pending.value = false
  }
}

async function loadRoles() {
  const first = await rbac.roles(1)
  const all = [...first.items]
  for (let page = 2; page <= Math.ceil(first.total / first.pageSize); page++) {
    all.push(...(await rbac.roles(page)).items)
  }
  roles.value = all
}

async function load() {
  await Promise.all([loadRoles(), rbac.menus().then(result => { menus.value = result })])
}

function readRole() {
  const role = selectedRole.value
  roleCode.value = role?.code ?? ''
  roleName.value = role?.name ?? ''
  roleStatus.value = role?.status ?? 'ACTIVE'
  roleMenus.value = undefined
  if (role) return run(async () => { roleMenus.value = await rbac.roleMenus(role.id) })
}

function readMenu() {
  const menu = selectedMenu.value
  menuName.value = menu?.name ?? ''
  parentId.value = menu?.parentId ?? ''
  permissionCode.value = menu?.permissionCode ?? ''
  kind.value = menu?.kind ?? 'MENU'
  routePath.value = menu?.routePath ?? ''
  sortNo.value = menu?.sortNo ?? 0
  menuStatus.value = menu?.status ?? 'ACTIVE'
}

function readUser() {
  userRoles.value = undefined
  const id = userId.value.trim()
  if (/^[1-9]\d*$/.test(id)) return run(async () => { userRoles.value = await rbac.userRoles(id) })
}

function reload() {
  return run(async () => {
    await load()
    if (selectedRole.value) {
      roleName.value = selectedRole.value.name
      roleStatus.value = selectedRole.value.status
      roleMenus.value = await rbac.roleMenus(selectedRole.value.id)
    }
    if (selectedMenu.value) readMenu()
    if (userRoles.value) userRoles.value = await rbac.userRoles(userRoles.value.userId)
  })
}

function saveRole() {
  if (!canManage.value) return
  return run(async () => {
    const current = selectedRole.value
    const role = current
      ? await rbac.editRole(current.id, { name: roleName.value.trim(), status: roleStatus.value, version: current.version })
      : await rbac.createRole({ code: roleCode.value.trim(), name: roleName.value.trim() })
    roleId.value = role.id
    await loadRoles()
    roleMenus.value = await rbac.roleMenus(role.id)
    saved.value = '角色已保存'
  })
}

function saveMenu() {
  if (!canManage.value) return
  return run(async () => {
    const current = selectedMenu.value
    const values = {
      name: menuName.value.trim(), parentId: parentId.value || null, sortNo: sortNo.value, kind: kind.value,
      routePath: kind.value === 'MENU' ? routePath.value.trim() || null : null,
    }
    const result = current
      ? await rbac.editMenu(current.id, { ...values, status: menuStatus.value, version: current.version })
      : await rbac.createMenu({ ...values, permissionCode: permissionCode.value.trim() })
    menuId.value = result.id
    menus.value = await rbac.menus()
    saved.value = '菜单已保存'
  })
}

function savePermissions() {
  const current = roleMenus.value
  if (!canManage.value || !current) return
  return run(async () => {
    roleMenus.value = await rbac.saveRoleMenus(current.roleId, { menuIds: current.menuIds, roleVersion: current.roleVersion })
    await loadRoles()
    saved.value = '角色权限已保存'
  })
}

function saveAssignments() {
  const current = userRoles.value
  if (!canManage.value || !current || !current.roleIds.length) return
  return run(async () => {
    userRoles.value = await rbac.saveUserRoles(current.userId, { roleIds: current.roleIds, userVersion: current.userVersion })
    saved.value = '用户角色已保存'
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="rbac" :aria-busy="pending">
    <div class="feedback">
      <ApiErrorNotice v-if="error" :error="error" />
      <p v-else-if="saved" role="status">{{ saved }}</p>
      <button v-if="error?.status === 409" type="button" :disabled="pending" @click="reload">重新读取服务器版本</button>
    </div>
    <section class="panel">
      <h2>角色</h2>
      <label>角色列表
        <select v-model="roleId" :disabled="pending" @change="readRole">
          <option value="">{{ canManage ? '新建角色' : '选择角色' }}</option>
          <option v-for="role in roles" :key="role.id" :value="role.id">
            {{ role.name }}（{{ role.code }}{{ role.status === 'DISABLED' ? ' · 已停用' : '' }}）
          </option>
        </select>
      </label>
      <form v-if="canManage" @submit.prevent="saveRole">
        <label v-if="!selectedRole">角色代码<input v-model="roleCode" required pattern="[A-Z][A-Z0-9_]*" minlength="2" maxlength="32"></label>
        <label>角色名称<input v-model="roleName" required maxlength="64"></label>
        <label v-if="selectedRole">角色状态<select v-model="roleStatus"><option value="ACTIVE">启用</option><option value="DISABLED">停用</option></select></label>
        <button type="submit" :disabled="pending">保存角色</button>
      </form>
      <form v-if="roleMenus" @submit.prevent="savePermissions">
        <fieldset :disabled="pending || !canManage">
          <legend>角色权限</legend>
          <label v-for="{ menu, depth } in menuRows" :key="menu.id" class="check" :style="{ paddingInlineStart: depth * 1.25 + 'rem' }">
            <input v-model="roleMenus.menuIds" type="checkbox" :value="menu.id">
            {{ menu.name }}（{{ menu.permissionCode }}）
          </label>
        </fieldset>
        <button v-if="canManage" type="submit" :disabled="pending">保存角色权限</button>
      </form>
    </section>
    <section class="panel">
      <h2>菜单树</h2>
      <label>菜单节点
        <select v-model="menuId" :disabled="pending" @change="readMenu">
          <option value="">{{ canManage ? '新建节点' : '选择节点' }}</option>
          <option v-for="{ menu, depth } in menuRows" :key="menu.id" :value="menu.id">{{ '　'.repeat(depth) }}{{ menu.name }}（{{ menu.kind }}）</option>
        </select>
      </label>
      <form v-if="canManage" @submit.prevent="saveMenu">
        <label>菜单名称<input v-model="menuName" maxlength="64" required></label>
        <label v-if="!selectedMenu">权限代码<input v-model="permissionCode" maxlength="128" required></label>
        <label>上级菜单<select v-model="parentId">
          <option value="">根节点</option>
          <option v-for="{ menu } in menuRows.filter(row => row.menu.kind === 'MENU' && row.menu.id !== menuId && !row.menu.id.startsWith('-'))"
            :key="menu.id" :value="menu.id">{{ menu.name }}</option>
        </select></label>
        <label>节点类型<select v-model="kind"><option value="MENU">菜单</option><option value="BUTTON">按钮</option></select></label>
        <label v-if="kind === 'MENU'">路由路径<input v-model="routePath" maxlength="255"></label>
        <label>排序<input v-model.number="sortNo" type="number" min="0" max="1000000" required></label>
        <label v-if="selectedMenu">菜单状态<select v-model="menuStatus"><option value="ACTIVE">启用</option><option value="DISABLED">停用</option></select></label>
        <button type="submit" :disabled="pending">保存菜单</button>
      </form>
      <p v-else-if="selectedMenu">{{ selectedMenu.permissionCode }} {{ selectedMenu.routePath }}</p>
    </section>
    <section class="panel">
      <h2>用户角色</h2>
      <form @submit.prevent="readUser">
        <label>用户编号<input v-model="userId" inputmode="numeric" pattern="[1-9][0-9]*" required @input="userRoles = undefined"></label>
        <button type="submit" :disabled="pending">读取用户角色</button>
      </form>
      <form v-if="userRoles" @submit.prevent="saveAssignments">
        <fieldset :disabled="pending || !canManage">
          <legend>分配角色</legend>
          <label v-for="role in roles" :key="role.id" class="check">
            <input v-model="userRoles.roleIds" type="checkbox" :value="role.id" :disabled="role.status === 'DISABLED' && !userRoles.roleIds.includes(role.id)">
            {{ role.name }}
          </label>
        </fieldset>
        <button v-if="canManage" type="submit" :disabled="pending || !userRoles.roleIds.length">保存用户角色</button>
      </form>
    </section>
  </div>
</template>

<style scoped>
.rbac { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr)); gap: 1rem; align-items: start; }
.feedback { grid-column: 1 / -1; }
.feedback:empty { display: none; }
.feedback button { margin-top: .5rem; }
.panel { display: grid; gap: .75rem; border: 1px solid #dce6df; border-radius: .65rem; padding: 1rem; background: white; }
h2 { margin: 0; font-size: 1.15rem; }
form, label { display: grid; gap: .45rem; }
fieldset { min-width: 0; border: 1px solid #dce6df; border-radius: .4rem; }
.check { display: flex; align-items: center; margin-block: .3rem; overflow-wrap: anywhere; }
input, select, button { min-width: 0; border: 1px solid #a5b5ac; border-radius: .4rem; padding: .45rem .65rem; font: inherit; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
