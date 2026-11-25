import { computed, reactive } from 'vue'
import { api, ApiError } from './api/client'
import type { LoginInput, MenuView, UserSelfView } from './generated/api-types'

type StaffRole = 'ADMIN' | 'DOCTOR'
const staffRoles: StaffRole[] = ['DOCTOR', 'ADMIN']
type SessionApi = Pick<typeof api, 'get' | 'login' | 'logout' | 'onSessionExpired' | 'restoreSession'>

export function createSession(client: SessionApi = api) {
  const state = reactive({
    profile: null as UserSelfView | null,
    menus: [] as MenuView[],
    role: null as StaffRole | null,
  })
  let revision = 0
  let restored = false
  let restoration: Promise<void> | undefined

  function reset() {
    revision++
    state.profile = null
    state.role = null
    state.menus = []
  }
  client.onSessionExpired(reset)

  const roles = computed(() => staffRoles.filter(role => state.profile?.roles.includes(role)))
  const can = (permission: string) => state.profile?.permissions.includes(permission) ?? false

  function selectRole(role: StaffRole) {
    if (roles.value.includes(role)) state.role = role
  }

  async function reload() {
    const requestRevision = ++revision
    const [profile, menus] = await Promise.all([client.get('/me'), client.get('/me/menus')])
    if (revision !== requestRevision) return
    const allowed = staffRoles.filter(role => profile.roles.includes(role))
    if (!allowed.length) {
      await logout()
      throw new ApiError(403, 'STAFF_REQUIRED', '此账号没有医生或管理员权限')
    }
    state.profile = profile
    state.menus = menus
    if (!state.role || !allowed.includes(state.role)) state.role = allowed[0]
  }

  async function restore() {
    if (restored) return
    restoration ??= (async () => {
      if (await client.restoreSession()) await reload()
    })().finally(() => {
      restored = true
      restoration = undefined
    })
    return restoration
  }

  async function login(input: LoginInput) {
    await restoration
    reset()
    await client.login(input)
    await reload()
    restored = true
  }

  async function logout() {
    reset()
    restored = true
    await client.logout()
  }

  return { state, roles, can, selectRole, reload, restore, login, logout }
}

export const session = createSession()
export type StaffSession = ReturnType<typeof createSession>
