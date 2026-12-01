<script setup lang="ts">
// Sign-in with Neon Auth. An admin signs in (or creates a Neon Auth account) with the email an owner
// added to the team, verifies it with a code Neon Auth emails, and the portal session starts.
// A forgotten password is reset with an emailed code too.
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '../api'
import { neonAuth, unwrap } from '../../auth-client'
import { admin, startSession } from '../store'

type Mode = 'signin' | 'signup' | 'verify' | 'forgot' | 'reset'
const mode = ref<Mode>('signin')
const email = ref('')
const password = ref('')
const name = ref('')
const code = ref('')
const error = ref('')
const info = ref('')
const busy = ref(false)

const auth = computed(() => neonAuth(admin.auth!))
const TITLES: Record<Mode, string> = {
  signin: 'Sign in to the admin portal',
  signup: 'Create your admin account',
  verify: 'Verify your email',
  forgot: 'Reset your password',
  reset: 'Choose a new password',
}

async function run(fn: () => Promise<void>) {
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/**
 * Signed in with Neon Auth: start the portal session, or ask for the email code first.
 * `quiet` (opening the page while already signed in, e.g. as a player): don't email a code or show
 * an error, just leave the sign-in form with the email filled in.
 */
async function enter(quiet = false) {
  try {
    await startSession()
  } catch (err) {
    if (quiet) return
    if (err instanceof ApiError && err.code === 'verify_email') {
      await unwrap(auth.value.emailOtp.sendVerificationOtp({ email: email.value, type: 'email-verification' }))
      code.value = ''
      info.value = `We emailed a code to ${email.value}.`
      mode.value = 'verify'
      return
    }
    throw err
  }
}

const submit = () =>
  run(async () => {
    info.value = ''
    if (mode.value === 'signin') {
      await unwrap(auth.value.signIn.email({ email: email.value, password: password.value }))
      await enter()
    } else if (mode.value === 'signup') {
      await unwrap(auth.value.signUp.email({ email: email.value, password: password.value, name: name.value.trim() || email.value.split('@')[0] }))
      await enter()
    } else if (mode.value === 'verify') {
      await unwrap(auth.value.emailOtp.verifyEmail({ email: email.value, otp: code.value.trim() }))
      await enter()
    } else if (mode.value === 'forgot') {
      await unwrap(auth.value.emailOtp.sendVerificationOtp({ email: email.value, type: 'forget-password' }))
      code.value = ''
      password.value = ''
      info.value = `If ${email.value} has an account, we emailed it a code.`
      mode.value = 'reset'
    } else {
      await unwrap(auth.value.emailOtp.resetPassword({ email: email.value, otp: code.value.trim(), password: password.value }))
      await unwrap(auth.value.signIn.email({ email: email.value, password: password.value }))
      await enter()
    }
  })

const resend = () =>
  run(async () => {
    await unwrap(auth.value.emailOtp.sendVerificationOtp({ email: email.value, type: mode.value === 'verify' ? 'email-verification' : 'forget-password' }))
    info.value = `We sent a new code to ${email.value}.`
  })

function go(m: Mode) {
  mode.value = m
  error.value = ''
  info.value = ''
}

const ready = computed(() => {
  if (!email.value) return false
  if (mode.value === 'signin' || mode.value === 'signup') return Boolean(password.value)
  if (mode.value === 'verify') return code.value.trim().length >= 4
  if (mode.value === 'reset') return code.value.trim().length >= 4 && password.value.length >= 8
  return true
})

// Already signed in with Neon Auth (e.g. the portal session ran out): go straight in.
onMounted(async () => {
  if (!admin.auth) return
  const session = await auth.value.getSession().catch(() => null)
  const user = session?.data?.user
  if (!user) return
  email.value = user.email
  await run(() => enter(true))
})
</script>

<template>
  <div class="center-screen">
    <div class="login">
      <div class="brand-mark"><span /></div>
      <div>
        <h1>Welcome to Marble Derby</h1>
        <p class="desc" style="text-align: center; margin-top: 4px">{{ TITLES[mode] }}</p>
      </div>
      <p v-if="!admin.auth" class="desc" style="text-align: center">
        Sign-in isn't set up on this server: set <code>NEON_AUTH_BASE_URL</code> (from <code>neon env pull</code>) and restart it.
      </p>
      <form v-else @submit.prevent="submit">
        <input
          v-model="email"
          class="input"
          type="email"
          placeholder="Email"
          autocomplete="username"
          autofocus
          aria-label="Email"
          :readonly="mode === 'verify' || mode === 'reset'"
        />
        <input v-if="mode === 'signup'" v-model="name" class="input" placeholder="Name (optional)" autocomplete="name" aria-label="Name" maxlength="60" />
        <input
          v-if="mode === 'verify' || mode === 'reset'"
          v-model="code"
          class="input"
          inputmode="numeric"
          placeholder="Code from the email"
          autocomplete="one-time-code"
          aria-label="Code from the email"
        />
        <input
          v-if="mode === 'signin' || mode === 'signup' || mode === 'reset'"
          v-model="password"
          class="input"
          type="password"
          :placeholder="mode === 'reset' ? 'New password (8+ characters)' : 'Password'"
          :autocomplete="mode === 'signin' ? 'current-password' : 'new-password'"
          aria-label="Password"
        />
        <p v-if="info" class="desc" style="text-align: center">{{ info }}</p>
        <p v-if="error" class="field"><span class="error">{{ error }}</span></p>
        <button class="btn primary" type="submit" :disabled="busy || !ready">
          <span v-if="busy" class="spinner" style="width: 12px; height: 12px" />
          {{ { signin: 'Sign in', signup: 'Create account', verify: 'Verify', forgot: 'Email me a code', reset: 'Set password and sign in' }[mode] }}
        </button>
        <p class="desc" style="text-align: center; font-size: 12px">
          <template v-if="mode === 'signin'">
            New here? <a href="#" @click.prevent="go('signup')">Create an account</a> with the email an owner added ·
            <a href="#" @click.prevent="go('forgot')">Forgot password</a>
          </template>
          <template v-else-if="mode === 'verify' || mode === 'reset'">
            <a href="#" @click.prevent="resend">Send a new code</a> · <a href="#" @click.prevent="go('signin')">Back to sign in</a>
          </template>
          <template v-else><a href="#" @click.prevent="go('signin')">Back to sign in</a></template>
        </p>
      </form>
    </div>
  </div>
</template>
