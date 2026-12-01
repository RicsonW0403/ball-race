<script setup lang="ts">
// Admin accounts (owners only): add someone by email (they sign in with a Neon Auth account for
// it), change roles, disable, sign someone out everywhere.
import { onMounted, reactive, ref } from 'vue'
import Icon from '../components/Icon.vue'
import Drawer from '../components/Drawer.vue'
import Toggle from '../components/Toggle.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { api } from '../api'
import { admin, call, checkSession, toast } from '../store'
import { ROLE_HINT, ROLE_LABEL, relative } from '../format'
import type { TeamMember } from '../types'

const ROLES = ['owner', 'admin', 'viewer'] as const
const team = ref<TeamMember[]>([])
const loading = ref(true)

async function load() {
  const r = await call(() => api.get<{ admins: TeamMember[] }>('/api/admin/team'))
  loading.value = false
  if (r) team.value = r.admins
}
onMounted(load)

const saving = ref(false)

// ----- add -----
const addOpen = ref(false)
const add = reactive({ email: '', name: '', role: 'admin' as (typeof ROLES)[number] })
const addError = ref('')
async function saveAdd() {
  saving.value = true
  addError.value = ''
  try {
    const r = await api.post<{ admin: TeamMember }>('/api/admin/team', { email: add.email.trim(), name: add.name.trim(), role: add.role })
    addOpen.value = false
    toast(`Added ${r.admin.email}. They sign in at ${location.origin}/admin with a Neon Auth account for this email.`, 'info')
    Object.assign(add, { email: '', name: '', role: 'admin' })
    load()
  } catch (err) {
    addError.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

// ----- edit -----
const editing = ref<TeamMember | null>(null)
const edit = reactive({ name: '', role: 'admin' as TeamMember['role'], enabled: true })
const editError = ref('')
function openEdit(m: TeamMember) {
  editing.value = m
  Object.assign(edit, { name: m.name, role: m.role, enabled: !m.disabled })
  editError.value = ''
}
async function saveEdit() {
  saving.value = true
  editError.value = ''
  try {
    await api.post(`/api/admin/team/${editing.value!.id}`, { name: edit.name.trim(), role: edit.role, disabled: !edit.enabled })
    toast('Saved')
    const self = editing.value!.id === admin.me?.id
    editing.value = null
    if (self) await checkSession()
    load()
  } catch (err) {
    editError.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

// ----- sign out -----
const signingOut = ref<TeamMember | null>(null)
async function signOut() {
  saving.value = true
  const r = await call(() => api.post<{ ended: number }>(`/api/admin/team/${signingOut.value!.id}/sign-out`))
  saving.value = false
  if (r) {
    toast(`Ended ${r.ended} session${r.ended === 1 ? '' : 's'}`)
    const self = signingOut.value!.id === admin.me?.id
    signingOut.value = null
    if (self) await checkSession()
    else load()
  }
}

function state(m: TeamMember) {
  if (m.disabled) return { label: 'Disabled', color: 'red' }
  if (!m.active) return { label: 'Not signed in yet', color: 'orange' }
  return { label: 'Active', color: 'green' }
}
</script>

<template>
  <div class="container section-head">
    <div>
      <h1>Team</h1>
      <p class="desc">Who can sign in to this admin portal, and what they can do.</p>
    </div>
    <button class="btn" @click="addOpen = true"><Icon name="plus" />Add admin</button>
  </div>

  <div class="container">
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr><th>Admin</th><th>Role</th><th class="hide-sm">Status</th><th class="hide-sm">Last seen</th><th class="actions" /></tr>
        </thead>
        <tbody>
          <tr v-for="m in team" :key="m.id">
            <td>
              <div class="cell-main">
                <div class="avatar" aria-hidden="true" style="width: 32px; height: 32px; font-size: 13px; flex-shrink: 0">{{ (m.name || m.email).slice(0, 1).toUpperCase() }}</div>
                <div style="min-width: 0">
                  <b>{{ m.name || m.email }}<span v-if="m.id === admin.me?.id" class="muted"> (you)</span></b>
                  <small>{{ m.email }}</small>
                  <small class="show-sm"><span class="status" :class="state(m).color">{{ state(m).label }}</span></small>
                </div>
              </div>
            </td>
            <td><span class="badge" :class="m.role === 'owner' ? 'purple' : m.role === 'admin' ? 'blue' : ''">{{ ROLE_LABEL[m.role] }}</span></td>
            <td class="hide-sm"><span class="status" :class="state(m).color">{{ state(m).label }}</span></td>
            <td class="hide-sm muted">
              {{ relative(m.last_seen_at) }}
              <small v-if="m.sessions" style="display: block">{{ m.sessions }} session{{ m.sessions === 1 ? '' : 's' }}</small>
            </td>
            <td class="actions">
              <div class="btn-row" style="justify-content: flex-end; flex-wrap: nowrap">
                <button class="btn" @click="openEdit(m)"><Icon name="pencil" /><span class="hide-sm">Edit</span></button>
                <button class="btn" :disabled="!m.sessions" title="Sign out everywhere" @click="signingOut = m"><Icon name="logout" /></button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="loading" class="empty"><span class="spinner" style="margin: 0 auto" /></div>
    </div>
    <div class="pager">
      <span class="muted">Owners: {{ ROLE_HINT.owner }}. Admins: {{ ROLE_HINT.admin }}. Viewers: {{ ROLE_HINT.viewer }}.</span>
    </div>
  </div>

  <Drawer v-if="addOpen" title="Add admin" :saving="saving" save-label="Add admin" :disabled="!add.email.trim()" @close="addOpen = false" @save="saveAdd">
    <div class="form-stack">
      <div class="field">
        <label for="add-email">Email</label>
        <input id="add-email" v-model="add.email" class="input" type="email" autocomplete="off" />
        <span class="hint">They sign in at /admin with a Neon Auth account for this email (they can create one there) once they verify it. Nothing is sent from here: tell them yourself.</span>
      </div>
      <div class="field">
        <label for="add-name">Name (optional)</label>
        <input id="add-name" v-model="add.name" class="input" maxlength="60" />
      </div>
      <div class="field">
        <label>Role</label>
        <div class="form-stack" style="gap: 8px">
          <label v-for="r in ROLES" :key="r" class="switch-row" style="cursor: pointer; align-items: center">
            <input v-model="add.role" type="radio" name="add-role" :value="r" class="check" />
            <div><div class="label">{{ ROLE_LABEL[r] }}</div><p class="desc">{{ ROLE_HINT[r] }}</p></div>
          </label>
        </div>
      </div>
      <p v-if="addError" class="field"><span class="error">{{ addError }}</span></p>
    </div>
  </Drawer>

  <Drawer v-if="editing" :title="`Edit ${editing.email}`" :saving="saving" @close="editing = null" @save="saveEdit">
    <div class="form-stack">
      <div class="field">
        <label for="edit-name">Name</label>
        <input id="edit-name" v-model="edit.name" class="input" maxlength="60" />
      </div>
      <div class="field">
        <label>Role</label>
        <div class="form-stack" style="gap: 8px">
          <label v-for="r in ROLES" :key="r" class="switch-row" style="cursor: pointer; align-items: center">
            <input v-model="edit.role" type="radio" name="edit-role" :value="r" class="check" />
            <div><div class="label">{{ ROLE_LABEL[r] }}</div><p class="desc">{{ ROLE_HINT[r] }}</p></div>
          </label>
        </div>
      </div>
      <Toggle v-model="edit.enabled" label="Can sign in" description="Turning this off signs them out everywhere at once. Their history stays." />
      <p v-if="editError" class="field"><span class="error">{{ editError }}</span></p>
    </div>
  </Drawer>

  <ConfirmDialog
    v-if="signingOut"
    :title="`Sign ${signingOut.email} out everywhere?`"
    message="Every portal session they have ends now. They can sign in again with Neon Auth unless you also turn off their access."
    confirm-label="Sign out everywhere"
    danger
    :busy="saving"
    @cancel="signingOut = null"
    @confirm="signOut"
  />

</template>
