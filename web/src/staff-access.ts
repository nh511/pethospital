import type { MenuView } from './generated/api-types'
import type { StaffSession } from './session'

const roleHome = { ADMIN: '/admin', DOCTOR: '/doctor' } as const

export function workspacePath(session: StaffSession) {
  return session.state.role ? roleHome[session.state.role] : '/login'
}

export function staffMenu(session: StaffSession) {
  const home = workspacePath(session)
  function visit(nodes: MenuView[]): Array<{ id: string; name: string; path: string }> {
    return nodes.flatMap(node => {
      const children = visit(node.children)
      const path = node.routePath
      return path?.startsWith(home + '/') && /^\/(admin|doctor)(\/[\w-]+)+$/.test(path)
        && session.can(node.permissionCode)
        ? [{ id: node.id, name: node.name, path }, ...children]
        : children
    })
  }
  return visit(session.state.menus)
}

export function staffGuard(session: StaffSession) {
  return async (to: { path: string; fullPath?: string; meta: { staff?: unknown; permission?: unknown; rolePage?: unknown } }) => {
    if (!to.meta.staff && to.path !== '/login') return true
    try {
      await session.restore()
    } catch {
      return to.path === '/login' ? true : '/login'
    }
    if (to.path === '/login') return session.state.profile ? workspacePath(session) : true
    if (!session.state.profile) return { path: '/login', query: { next: to.fullPath ?? to.path } }
    const role = to.path.startsWith('/admin') ? 'ADMIN' : 'DOCTOR'
    if (!session.roles.value.includes(role)) return '/forbidden'
    session.selectRole(role)
    if (typeof to.meta.permission === 'string') return session.can(to.meta.permission) || '/forbidden'
    if (to.meta.rolePage === true) return true
    return to.path === workspacePath(session) || staffMenu(session).some(menu => menu.path === to.path)
      ? true : '/forbidden'
  }
}
