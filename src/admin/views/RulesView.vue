<script setup lang="ts">
// The global game rules: view, edit (admins), and every saved version with who saved it.
import { computed, onMounted, reactive, ref } from 'vue'
import Icon from '../components/Icon.vue'
import Drawer from '../components/Drawer.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { api, ApiError } from '../api'
import { call, can, toast } from '../store'
import { dateTime, relative } from '../format'
import { FIELDS, expectedReturn, fromText, show, toText, type RuleKey } from '../rules-form'
import type { Rules, RulesResponse } from '../types'

interface Version {
  id: number
  note: string
  admin_email: string | null
  created_at: number
  rules: Rules
}

const data = ref<RulesResponse | null>(null)
const history = ref<Version[]>([])

async function load() {
  const [r, h] = await Promise.all([
    call(() => api.get<RulesResponse>('/api/admin/rules')),
    call(() => api.get<{ history: Version[] }>('/api/admin/rules/history')),
  ])
  if (r) data.value = r
  if (h) history.value = h.history
}
onMounted(load)

// ----- edit -----
const editing = ref(false)
const saving = ref(false)
const form = reactive({} as Record<RuleKey, string>)
const note = ref('')
const formError = ref('')

function openEdit() {
  for (const f of FIELDS) form[f.key] = toText(f.key, data.value!.rules[f.key])
  note.value = ''
  formError.value = ''
  editing.value = true
}

/** The house edge the form would give, or null while a payout is mistyped. */
const previewReturn = computed(() => {
  try {
    return expectedReturn(fromText('payouts_pct', form.payouts_pct ?? '') as number[])
  } catch {
    return null
  }
})

async function save() {
  let rules: Rules
  try {
    rules = Object.fromEntries(FIELDS.map((f) => [f.key, fromText(f.key, form[f.key])])) as unknown as Rules
  } catch (err) {
    formError.value = (err as Error).message
    return
  }
  saving.value = true
  formError.value = ''
  try {
    data.value = await api.put<RulesResponse>('/api/admin/rules', { rules, version: data.value!.version, note: note.value.trim() || undefined })
    editing.value = false
    toast('Rules saved. They apply from each room’s next round.')
    load()
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      toast(err.message, 'error')
      editing.value = false
      load()
    } else formError.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

// ----- restore -----
const restoring = ref<Version | null>(null)
const restoreBusy = ref(false)
async function restore() {
  restoreBusy.value = true
  const r = await call(() => api.post<RulesResponse>(`/api/admin/rules/history/${restoring.value!.id}/restore`, { version: data.value!.version }))
  restoreBusy.value = false
  if (r) {
    toast(`Restored version ${restoring.value!.id}.`)
    restoring.value = null
    load()
  }
}

/** Fields of a version that differ from the one before it. */
function changes(v: Version, i: number) {
  const prev = history.value[i + 1]?.rules ?? data.value?.defaults
  if (!prev) return []
  return FIELDS.filter((f) => JSON.stringify(v.rules[f.key]) !== JSON.stringify(prev[f.key])).map((f) => `${f.label}: ${show(f.key, v.rules[f.key])}`)
}
</script>

<template>
  <div class="container section-head">
    <div>
      <h1>Game rules</h1>
      <p class="desc">Defaults for every room. A room can override them on its own page. Rounds already running keep the rules they started with.</p>
    </div>
    <button v-if="can('admin') && data" class="btn" @click="openEdit"><Icon name="pencil" />Edit</button>
  </div>

  <div v-if="!data" class="container empty"><span class="spinner" style="margin: 0 auto" /></div>
  <template v-else>
    <div class="container">
      <dl v-for="f in FIELDS" :key="f.key" class="kv">
        <dt>{{ f.label }}</dt>
        <dd>
          {{ show(f.key, data.rules[f.key]) }}
          <small v-if="JSON.stringify(data.rules[f.key]) !== JSON.stringify(data.defaults[f.key])" class="muted">default {{ show(f.key, data.defaults[f.key]) }}</small>
        </dd>
      </dl>
      <div class="pager">
        <span>
          With 7 equally likely marbles a bet returns {{ (data.expected_return * 100).toFixed(1) }}% of its stake on average
          (house edge {{ ((1 - data.expected_return) * 100).toFixed(1) }}%), before jackpots.
        </span>
        <span class="muted">{{ data.version ? `Version ${data.version}, saved ${relative(data.updatedAt)}` : 'Defaults, never edited' }}</span>
      </div>
    </div>

    <div class="container">
      <div class="section-head">
        <div>
          <h2>Saved versions</h2>
          <p class="desc">Every save is kept with who made it, and any version can be restored.</p>
        </div>
      </div>
      <div class="table-wrap">
        <table v-if="history.length" class="table">
          <thead>
            <tr><th>Version</th><th>Change</th><th class="hide-sm">By</th><th class="hide-sm">When</th><th class="actions" /></tr>
          </thead>
          <tbody>
            <tr v-for="(v, i) in history" :key="v.id">
              <td class="muted">#{{ v.id }}</td>
              <td>
                {{ v.note }}
                <small v-for="c in changes(v, i)" :key="c" class="muted" style="display: block">{{ c }}</small>
              </td>
              <td class="hide-sm">{{ v.admin_email ?? '–' }}</td>
              <td class="hide-sm muted">{{ dateTime(v.created_at) }}</td>
              <td class="actions">
                <span v-if="v.id === data.version" class="badge green">Current</span>
                <button v-else-if="can('admin')" class="btn" @click="restoring = v"><Icon name="undo" />Restore</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty"><b>No saved versions yet</b>The game is running on its default rules.</div>
      </div>
    </div>
  </template>

  <Drawer v-if="editing" title="Edit game rules" :saving="saving" save-label="Save rules" @close="editing = false" @save="save">
    <div class="form-stack">
      <div v-for="f in FIELDS" :key="f.key" class="field">
        <label :for="`rule-${f.key}`">{{ f.label }}</label>
        <div class="input-affix">
          <input :id="`rule-${f.key}`" v-model="form[f.key]" class="input" :class="{ 'has-suffix': f.suffix }" inputmode="decimal" />
          <span v-if="f.suffix" class="suffix">{{ f.suffix }}</span>
        </div>
        <span class="hint">{{ f.hint }}</span>
      </div>
      <p v-if="previewReturn !== null" class="desc">
        These payouts return {{ (previewReturn * 100).toFixed(1) }}% of stakes on average (house edge {{ ((1 - previewReturn) * 100).toFixed(1) }}%), before jackpots.
      </p>
      <div class="field">
        <label for="rule-note">Note (optional)</label>
        <input id="rule-note" v-model="note" class="input" maxlength="200" placeholder="Why you changed it" />
      </div>
      <p v-if="formError" class="field"><span class="error">{{ formError }}</span></p>
    </div>
  </Drawer>

  <ConfirmDialog
    v-if="restoring"
    :title="`Restore version ${restoring.id}?`"
    message="Its rules become the current rules (saved as a new version), from each room’s next round."
    confirm-label="Restore"
    :busy="restoreBusy"
    @cancel="restoring = null"
    @confirm="restore"
  />
</template>
