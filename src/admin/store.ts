// Admin state: who is signed in, and toasts.

import { reactive } from 'vue'
import { api, ApiError } from './api'
import { neonAuth, sessionJwt } from '../auth-client'

export type Role = 'owner' | 'admin' | 'viewer'

export interface Me {
  id: number
  email: string
  name: string
  role: Role
}

interface Toast {
  id: number
  kind: 'success' | 'error' | 'info'
  text: string
}

export const admin = reactive({
  checked: false,
  /** false when the server has no database (the admin portal is off). */
  available: true,
  unavailableReason: '',
  /** false until the first admin account exists. */
  configured: true,
  /** Neon Auth's URL, where admins sign in; null when the server has no Neon Auth. */
  auth: null as string | null,
  me: null as Me | null,
  toasts: [] as Toast[],
})

const RANK: Record<Role, number> = { viewer: 1, admin: 2, owner: 3 }
/** Whether the signed-in admin has at least this role (the server checks again on every request). */
export const can = (role: Role) => Boolean(admin.me && RANK[admin.me.role] >= RANK[role])

let toastId = 0
export function toast(text: string, kind: Toast['kind'] = 'success') {
  const id = ++toastId
  admin.toasts.push({ id, kind, text })
  setTimeout(() => (admin.toasts = admin.toasts.filter((t) => t.id !== id)), kind === 'error' ? 7000 : 3500)
}

export async function checkSession() {
  try {
    const s = await api.get<{ configured: boolean; admin: Me | null; auth: string | null }>('/api/admin/session')
    admin.available = true
    admin.configured = s.configured
    admin.auth = s.auth
    admin.me = s.admin
  } catch (err) {
    admin.available = false
    admin.unavailableReason = err instanceof Error ? err.message : String(err)
  } finally {
    admin.checked = true
  }
}

/**
 * After signing in with Neon Auth: hand its token to the server, which starts the portal session.
 * Throws ApiError with code 'verify_email' (verify first), 'not_admin' or 'disabled'.
 */
export async function startSession() {
  const token = await sessionJwt(neonAuth(admin.auth!))
  if (!token) throw new ApiError(401, 'You are not signed in to Neon Auth')
  await api.post('/api/admin/login', {}, { Authorization: `Bearer ${token}` })
  await checkSession()
}

export async function logout() {
  await api.post('/api/admin/logout').catch(() => {})
  if (admin.auth) await neonAuth(admin.auth).signOut().catch(() => {})
  admin.me = null
}

/** Run an API call; show its error as a toast and return null instead of throwing. */
export async function call<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      admin.me = null
      toast('Your session ended. Sign in again.', 'info')
      return null
    }
    toast(err instanceof Error ? err.message : String(err), 'error')
    return null
  }
}

/** Calls `fn` now and every `ms` while the tab is visible; returns a stop function. */
export function poll(fn: () => unknown, ms: number) {
  fn()
  const t = setInterval(() => {
    if (document.visibilityState === 'visible') fn()
  }, ms)
  return () => clearInterval(t)
}
