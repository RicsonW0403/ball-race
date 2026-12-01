<script setup lang="ts">
// One room: live status, name, track and on/off, its own rule overrides, Best Run reset, recent rounds.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import Icon from '../components/Icon.vue'
import Drawer from '../components/Drawer.vue'
import Toggle from '../components/Toggle.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { api } from '../api'
import { call, can, poll, toast } from '../store'
import { detailTitle } from '../router'
import { MARBLES, PHASES, TRACK_INFO, coins, dateTime, marbleName, secs } from '../format'
import { FIELDS, fromText, show, toText, type RuleKey } from '../rules-form'
import type { AdminRoom, AdminRound, Overrides, RulesResponse } from '../types'

const props = defineProps<{ id: string }>()
const room = ref<AdminRoom | null>(null)
const rounds = ref<AdminRound[]>([])
const rules = ref<RulesResponse | null>(null)
const missing = ref(false)

async function loadRoom() {
  try {
    room.value = (await api.get<{ room: AdminRoom }>(`/api/admin/rooms/${props.id}`)).room
    detailTitle.value = room.value.name
  } catch {
    missing.value = !room.value
  }
}
async function loadRounds() {
  const r = await api.get<{ rounds: AdminRound[] }>(`/api/admin/rooms/${props.id}/rounds?limit=30`).catch(() => null)
  if (r) rounds.value = r.rounds
}
const stopRoom = poll(loadRoom, 3000)
const stopRounds = poll(loadRounds, 5000)
call(() => api.get<RulesResponse>('/api/admin/rules')).then((r) => (rules.value = r))
onBeforeUnmount(() => {
  stopRoom()
  stopRounds()
  detailTitle.value = ''
})
watch(() => props.id, () => {
  room.value = null
  loadRoom()
  loadRounds()
})

// ----- name and on/off -----
const editOpen = ref(false)
const edit = reactive({ name: '', enabled: true, track: 'long' })
const saving = ref(false)
function openEdit() {
  Object.assign(edit, { name: room.value!.name, enabled: room.value!.enabled, track: room.value!.track })
  editOpen.value = true
}
const trackChanged = computed(() => room.value && edit.track !== room.value.track)
async function saveEdit() {
  saving.value = true
  const changed = trackChanged.value
  const ok = await call(() => api.post(`/api/admin/rooms/${props.id}`, { name: edit.name.trim(), enabled: edit.enabled, track: edit.track }))
  saving.value = false
  if (ok) {
    toast(changed ? 'Room saved. The new track starts with its next round.' : 'Room saved')
    editOpen.value = false
    loadRoom()
  }
}

// ----- overrides -----
const OVERRIDABLE = FIELDS.filter((f) => f.key !== 'start_balance')
const overOpen = ref(false)
const over = reactive({} as Record<RuleKey, string>)
const overError = ref('')
function openOverrides() {
  for (const f of OVERRIDABLE) {
    const v = room.value!.overrides[f.key as keyof Overrides]
    over[f.key] = v === undefined ? '' : toText(f.key, v)
  }
  overError.value = ''
  overOpen.value = true
}
async function saveOverrides() {
  let overrides: Record<string, unknown>
  try {
    overrides = Object.fromEntries(OVERRIDABLE.filter((f) => over[f.key].trim() !== '').map((f) => [f.key, fromText(f.key, over[f.key])]))
  } catch (err) {
    overError.value = (err as Error).message
    return
  }
  saving.value = true
  overError.value = ''
  try {
    await api.post(`/api/admin/rooms/${props.id}`, { overrides })
    toast(Object.keys(overrides).length ? 'Room rules saved. They apply from its next round.' : 'Room uses the game rules again')
    overOpen.value = false
    loadRoom()
  } catch (err) {
    overError.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}
const overrideList = computed(() =>
  room.value ? OVERRIDABLE.filter((f) => room.value!.overrides[f.key as keyof Overrides] !== undefined) : [],
)

// ----- reset Best Run -----
const resetting = ref(false)
const resetBusy = ref(false)
async function reset() {
  resetBusy.value = true
  const ok = await call(() => api.post(`/api/admin/rooms/${props.id}/reset`))
  resetBusy.value = false
  if (ok) {
    toast('Best Run reset')
    resetting.value = false
    loadRoom()
  }
}

const phase = computed(() => (room.value?.phase ? PHASES[room.value.phase] : null))
</script>

<template>
  <div v-if="missing" class="container empty"><b>No such room</b>It may have been removed.</div>
  <div v-else-if="!room" class="container empty"><span class="spinner" style="margin: 0 auto" /></div>
  <template v-else>
    <div class="container section-head">
      <div>
        <h1>{{ room.name }}</h1>
        <p class="desc">
          <span class="status" :class="room.enabled ? phase?.color : ''">{{ room.enabled ? (phase?.label ?? 'Starting') : 'Off' }}</span>
          · {{ TRACK_INFO[room.track]?.label ?? room.track }} track
          <template v-if="room.round"> · round {{ room.round }}</template> · {{ room.online }} watching
        </p>
      </div>
      <div v-if="can('admin')" class="btn-row">
        <button class="btn" @click="openEdit"><Icon name="pencil" />Edit</button>
        <button class="btn" @click="openOverrides"><Icon name="dice" />Room rules</button>
        <button class="btn" @click="resetting = true"><Icon name="refresh" />Reset Best Run</button>
      </div>
    </div>

    <div class="two-col">
      <div>
        <div class="container">
          <div class="section-head">
            <div>
              <h2>Recent rounds</h2>
              <p class="desc">The result of a round still taking bets is never shown, here or to players.</p>
            </div>
          </div>
          <div class="table-wrap">
            <table v-if="rounds.length" class="table">
              <thead>
                <tr>
                  <th>Round</th>
                  <th>Result</th>
                  <th class="hide-sm">Winner time</th>
                  <th class="num">Staked</th>
                  <th class="num hide-sm">Paid</th>
                  <th class="num">House net</th>
                  <th class="hide-sm">Opened</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in rounds" :key="r.id">
                  <td>
                    <b style="font-weight: 500">#{{ r.number }}</b>
                    <small style="display: block"><span class="status" :class="PHASES[r.phase]?.color">{{ PHASES[r.phase]?.label ?? r.phase }}</span></small>
                  </td>
                  <td>
                    <span v-if="r.result" class="marbles" :title="r.result.map(marbleName).join(', ')">
                      <span v-for="(m, i) in r.result" :key="m" class="marble" :class="{ p1: i === 0 }">{{ MARBLES[m]?.n ?? m }}</span>
                    </span>
                    <span v-else class="muted">hidden until bets close</span>
                  </td>
                  <td class="hide-sm">{{ secs(r.winner_time_ms) }}</td>
                  <td class="num">{{ coins(r.staked) }}</td>
                  <td class="num hide-sm">{{ coins(r.returned + r.jackpot_paid) }}<small v-if="r.jackpot_paid" class="muted" style="display: block">jackpot {{ coins(r.jackpot_paid) }}</small></td>
                  <td class="num" :class="r.house_net < 0 ? 'neg' : ''">{{ coins(r.house_net) }}</td>
                  <td class="hide-sm muted">{{ dateTime(r.opens_at) }}</td>
                </tr>
              </tbody>
            </table>
            <div v-else class="empty"><b>No rounds yet</b>{{ room.enabled ? 'The first round starts shortly.' : 'Switch the room on to start it.' }}</div>
          </div>
        </div>
      </div>

      <div>
        <div class="container">
          <dl class="kv"><dt>Track</dt><dd>{{ TRACK_INFO[room.track]?.label ?? room.track }} <span class="muted">{{ TRACK_INFO[room.track]?.seconds }}</span></dd></dl>
          <dl class="kv"><dt>Jackpot</dt><dd>{{ coins(room.jackpot) }}</dd></dl>
          <dl class="kv"><dt>Best run</dt><dd>{{ secs(room.best_time_ms) }} <span class="muted">{{ room.best_time_ms ? marbleName(room.best_ball) : '' }}</span></dd></dl>
          <dl class="kv"><dt>Rounds played</dt><dd>{{ room.rounds_played.toLocaleString() }}</dd></dl>
          <dl class="kv"><dt>Staked</dt><dd>{{ coins(room.staked) }}</dd></dl>
          <dl class="kv"><dt>Paid back</dt><dd>{{ coins(room.returned) }}</dd></dl>
          <dl class="kv"><dt>Jackpots paid</dt><dd>{{ coins(room.jackpot_paid) }}</dd></dl>
          <dl class="kv"><dt>House net</dt><dd :class="room.house_net < 0 ? 'neg' : ''">{{ coins(room.house_net) }}</dd></dl>
        </div>
        <div class="container">
          <div class="section-head">
            <div>
              <h2>Room rules</h2>
              <p class="desc">{{ overrideList.length ? 'This room overrides:' : 'Uses the game rules.' }}</p>
            </div>
          </div>
          <dl v-for="f in overrideList" :key="f.key" class="kv">
            <dt>{{ f.label }}</dt>
            <dd>{{ show(f.key, room.overrides[f.key as keyof Overrides]!) }}</dd>
          </dl>
        </div>
      </div>
    </div>
  </template>

  <Drawer v-if="editOpen" title="Edit room" :saving="saving" :disabled="!edit.name.trim()" @close="editOpen = false" @save="saveEdit">
    <div class="form-stack">
      <div class="field">
        <label for="room-name">Name</label>
        <input id="room-name" v-model="edit.name" class="input" maxlength="40" />
      </div>
      <div class="field">
        <label for="room-track">Track</label>
        <select id="room-track" v-model="edit.track" class="input">
          <option v-for="(t, id) in TRACK_INFO" :key="id" :value="id">{{ t.label }} · {{ t.seconds }}</option>
        </select>
        <span class="hint">{{ TRACK_INFO[edit.track]?.detail }}. Applies from the room's next round.</span>
        <span v-if="trackChanged && room?.best_time_ms" class="hint" style="color: var(--warn, #b45309)">
          Changing the track clears this room's Best Run record ({{ secs(room.best_time_ms) }}): times on another track don't compare. The jackpot stays.
        </span>
      </div>
      <Toggle v-model="edit.enabled" label="Room is on" description="A room switched off finishes its current round, then stops. Players no longer see it in the lobby." />
    </div>
  </Drawer>

  <Drawer v-if="overOpen" title="Room rules" :saving="saving" save-label="Save room rules" @close="overOpen = false" @save="saveOverrides">
    <div class="form-stack">
      <p class="desc">Fill in only what this room should do differently. Empty fields use the game rules (shown greyed out).</p>
      <div v-for="f in OVERRIDABLE" :key="f.key" class="field">
        <label :for="`over-${f.key}`">{{ f.label }}</label>
        <div class="input-affix">
          <input
            :id="`over-${f.key}`"
            v-model="over[f.key]"
            class="input"
            :class="{ 'has-suffix': f.suffix }"
            inputmode="decimal"
            :placeholder="rules ? toText(f.key, rules.rules[f.key]) : ''"
          />
          <span v-if="f.suffix" class="suffix">{{ f.suffix }}</span>
        </div>
        <span class="hint">{{ f.hint }}</span>
      </div>
      <p v-if="overError" class="field"><span class="error">{{ overError }}</span></p>
    </div>
  </Drawer>

  <ConfirmDialog
    v-if="resetting"
    title="Reset Best Run?"
    :message="`The record (${secs(room?.best_time_ms)}) is cleared and the jackpot goes back to its start amount. The jackpot now holds ${coins(room?.jackpot)} coins.`"
    confirm-label="Reset"
    danger
    :busy="resetBusy"
    @cancel="resetting = false"
    @confirm="reset"
  />
</template>
