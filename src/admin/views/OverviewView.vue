<script setup lang="ts">
// Every room live (phase, round, watchers, jackpot, money) with on/off switches, and the totals.
import { computed, onBeforeUnmount, ref } from 'vue'
import Icon from '../components/Icon.vue'
import { api } from '../api'
import { call, can, poll, toast } from '../store'
import { href, navigate } from '../router'
import { PHASES, coins, int, marbleName, secs, TRACK_INFO } from '../format'
import type { Overview } from '../types'

const data = ref<Overview | null>(null)
const error = ref('')
const adding = ref(false)
const now = ref(Date.now())
/** Server clock minus ours, so countdowns match the server. */
let offset = 0

async function load() {
  try {
    data.value = await api.get<Overview>('/api/admin/overview')
    offset = data.value.server_time - Date.now()
    error.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}
const stop = poll(load, 3000)
const tick = setInterval(() => (now.value = Date.now() + offset), 1000)
onBeforeUnmount(() => {
  stop()
  clearInterval(tick)
})

async function toggle(id: string, enabled: boolean) {
  const room = data.value?.rooms.find((r) => r.id === id)
  if (room) room.enabled = enabled
  await call(() => api.post(`/api/admin/rooms/${id}`, { enabled }))
  load()
}

async function addRoom() {
  adding.value = true
  const r = await call(() => api.post<{ rooms: { id: string; name: string }[] }>('/api/admin/rooms', { count: 1 }))
  adding.value = false
  if (r) {
    toast(`${r.rooms[0].name} added. It starts its first round in a moment.`)
    load()
  }
}

const t = computed(() => data.value?.totals)
const houseEdge = computed(() => {
  if (!t.value || !t.value.staked) return null
  return t.value.house_net / t.value.staked
})
function phaseText(r: Overview['rooms'][number]) {
  if (!r.phase) return r.enabled ? 'Starting' : 'Off'
  if (r.phase === 'betting' && r.closes_at) return `Betting · ${Math.max(0, Math.ceil((r.closes_at - now.value) / 1000))}s`
  return PHASES[r.phase]?.label ?? r.phase
}
</script>

<template>
  <div class="container section-head">
    <div>
      <h1>Rooms</h1>
      <p class="desc">
        <template v-if="data">
          {{ data.totals.enabled }} of {{ data.totals.rooms }} rooms on · {{ int(data.totals.online) }} watching now. Rule changes apply from each room’s next round.
        </template>
        <template v-else>Loading…</template>
      </p>
    </div>
    <button v-if="can('admin')" class="btn" :disabled="adding" @click="addRoom"><Icon name="plus" />Add room</button>
  </div>

  <div v-if="error" class="alert error"><Icon name="alert" /><div><b>Could not load the rooms</b><p>{{ error }}</p></div></div>

  <div v-if="data && !data.engine.running" class="alert warn">
    <Icon name="alert" />
    <div>
      <template v-if="data.engine.state === 'waiting'">
        <b>Waiting for another server to stop running the rooms</b>
        <p>Only one server runs the rooms on a database. This happens for a moment during a deploy; if it lasts, another server with the same <code>DATABASE_URL</code> is still running (set <code>GAME_ENGINE=off</code> on it).</p>
      </template>
      <template v-else-if="data.engine.state === 'starting'">
        <b>The rooms are starting</b>
        <p>They open their first rounds in a moment.</p>
      </template>
      <template v-else-if="!data.engine.enabled">
        <b>Rooms aren’t running in this server</b>
        <p>This server has <code>GAME_ENGINE=off</code>. Exactly one server should run the rooms.</p>
      </template>
      <template v-else>
        <b>The rooms aren’t running</b>
        <p>{{ data.engine.error ?? 'The room engine stopped.' }} Check the server log (is the simulation bundle built? <code>npm run build:sim</code>).</p>
      </template>
    </div>
  </div>

  <div v-if="t" class="grid-tiles">
    <div class="container tile">
      <div class="label"><Icon name="history" />Rounds settled</div>
      <div class="value">{{ int(t.rounds) }}</div>
      <div class="sub">across all rooms</div>
    </div>
    <div class="container tile">
      <div class="label"><Icon name="coins" />Total staked</div>
      <div class="value">{{ coins(t.staked) }}</div>
      <div class="sub">paid back {{ coins(t.returned) }} + jackpots {{ coins(t.jackpot_paid) }}</div>
    </div>
    <div class="container tile">
      <div class="label"><Icon name="award" />House net</div>
      <div class="value">{{ coins(t.house_net) }}</div>
      <div class="sub">{{ houseEdge === null ? 'no bets yet' : `${(houseEdge * 100).toFixed(1)}% of stakes kept` }}</div>
    </div>
    <div class="container tile">
      <div class="label"><Icon name="users" />Players</div>
      <div class="value">{{ int(t.players) }}</div>
      <div class="sub">{{ coins(t.balances) }} coins in wallets · {{ coins(t.jackpots_open) }} in jackpots</div>
    </div>
  </div>

  <div class="container">
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr>
            <th>Room</th>
            <th>Status</th>
            <th class="num hide-sm">Round</th>
            <th class="num hide-sm">Watching</th>
            <th class="num">Jackpot</th>
            <th class="hide-sm">Best run</th>
            <th class="num hide-sm">Staked</th>
            <th class="num hide-sm">House net</th>
            <th class="actions">On</th>
          </tr>
        </thead>
        <tbody v-if="data">
          <tr v-for="r in data.rooms" :key="r.id" class="clickable" @click="navigate(`/rooms/${r.id}`)">
            <td>
              <div class="cell-main">
                <div style="min-width: 0">
                  <a :href="href(`/rooms/${r.id}`)" @click.stop><b>{{ r.name }}</b></a>
                  <small>{{ TRACK_INFO[r.track]?.label ?? r.track }} track<template v-if="Object.keys(r.overrides).length"> · own rules</template></small>
                </div>
              </div>
            </td>
            <td><span class="status" :class="r.enabled ? PHASES[r.phase ?? '']?.color : ''">{{ phaseText(r) }}</span></td>
            <td class="num hide-sm">{{ r.round ?? r.rounds_played }}</td>
            <td class="num hide-sm">{{ r.online }}</td>
            <td class="num">{{ coins(r.jackpot) }}</td>
            <td class="hide-sm">
              <template v-if="r.best_time_ms">{{ secs(r.best_time_ms) }} <small class="muted">{{ marbleName(r.best_ball) }}</small></template>
              <span v-else class="muted">–</span>
            </td>
            <td class="num hide-sm">{{ coins(r.staked) }}</td>
            <td class="num hide-sm" :class="r.house_net < 0 ? 'neg' : ''">{{ coins(r.house_net) }}</td>
            <td class="actions" @click.stop>
              <button
                type="button"
                class="switch"
                :class="{ on: r.enabled }"
                role="switch"
                :aria-checked="r.enabled"
                :aria-label="`${r.name} on`"
                :disabled="!can('admin')"
                @click="toggle(r.id, !r.enabled)"
              />
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!data && !error" class="empty"><span class="spinner" style="margin: 0 auto" /></div>
      <div v-else-if="data && !data.rooms.length" class="empty"><b>No rooms yet</b>The engine creates 40 rooms on its first start.</div>
    </div>
    <div class="pager">
      <span class="muted">A room switched off finishes its current round, then stops. Every room that’s on runs around the clock, even with nobody watching.</span>
    </div>
  </div>
</template>
