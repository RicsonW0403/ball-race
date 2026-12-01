// Neon Auth (managed Better Auth) in the browser, shared by the game and the admin portal.
// The browser signs in with Neon Auth directly, then sends a short-lived token (a JWT valid 15
// minutes) to this app's server as `Authorization: Bearer <jwt>`. The SDK delivers that JWT as the
// session's `token` (from Neon Auth's set-auth-jwt header) and caches the session until it expires.

import { createAuthClient } from '@neon/auth'
import { BetterAuthVanillaAdapter } from '@neon/auth/vanilla/adapters'

export type AuthResult<T = unknown> = { data: T | null; error: { message?: string; status?: number; code?: string } | null }
type R<T = unknown> = Promise<AuthResult<T>>

export interface AuthUserInfo {
  id: string
  email: string
  name: string
  emailVerified: boolean
}

/**
 * The calls this app uses. The client has them at run time (@neon/auth includes the email-OTP and
 * JWT plugins), but the package's types lose the plugin methods, so they're declared here.
 */
export interface NeonAuthClient {
  signIn: { email(body: { email: string; password: string }): R }
  signUp: { email(body: { email: string; password: string; name: string }): R }
  signOut(): R
  getSession(): R<{ user: AuthUserInfo; session: { token?: string } } | null>
  emailOtp: {
    sendVerificationOtp(body: { email: string; type: 'email-verification' | 'forget-password' }): R
    verifyEmail(body: { email: string; otp: string }): R
    resetPassword(body: { email: string; otp: string; password: string }): R
  }
}

let client: NeonAuthClient | null = null
let clientUrl = ''

/** The Neon Auth client for the server's Auth URL (GET /api/status → auth). */
export function neonAuth(url: string): NeonAuthClient {
  if (!client || clientUrl !== url) {
    client = createAuthClient(url, { adapter: BetterAuthVanillaAdapter() }) as unknown as NeonAuthClient
    clientUrl = url
  }
  return client
}

/** The signed-in session's JWT for this app's API, or null when signed out. */
export async function sessionJwt(c: NeonAuthClient): Promise<string | null> {
  const { data } = await c.getSession().catch(() => ({ data: null }))
  const t = data?.session?.token
  return t && t.split('.').length === 3 ? t : null
}

/** Neon Auth calls return { data, error }; this returns the data or throws the error's message. */
export async function unwrap<T>(p: R<T> | AuthResult<T>): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(error.message || `Neon Auth error ${error.status ?? ''}`.trim())
  return data as T
}
