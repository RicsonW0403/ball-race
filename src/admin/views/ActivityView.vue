<script setup lang="ts">
// What admins changed and who did it: rules, rooms, player balances, accounts.
import { onMounted, ref } from 'vue'
import Icon from '../components/Icon.vue'
import { api } from '../api'
import { call } from '../store'
import { dateTime, relative, signedCoins } from '../format'

interface Entry {
  id: number
  admin_email: string | null
  action: string
  target: string | null
  detail: Record<string, unknown> | null
  created_at: number
}

const ACTIONS: Record<string, string> = {
  'rules.save': 'Changed the game rules',
  'rules.restore': 'Restored the game rules',
  'room.add': 'Added rooms',
  'room.update': 'Changed a room',
  'room.reset': 'Reset Best Run',
  'player.credit': 'Credited a player',
  'player.debit': 'Debited a player',
  'team.add': 'Added an admin',
  'team.update': 'Changed an admin',
  'team.reset-link': 'Made a setup link',
  'team.sign-out': 'Signed an admin out everywhere',
  'password.setup': 'Set their password',
  'password.change': 'Changed their password',
}

const PAGE = 50
const rows = ref<Entry[]>([])
const more = ref(true)
const loading = ref(false)

async function load(reset = false) {
  loading.value = true
  const before = reset || !rows.value.length ? '' : `&before=${rows.value.at(-1)!.id}`
  const r = await call(() => api.get<{ activity: Entry[] }>(`/api/admin/activity?limit=${PAGE}${before}`))
  loading.value = false
  if (!r) return
  rows.value = reset ? r.activity : [...rows.value, ...r.activity]
  more.value = r.activity.length === PAGE
}
onMounted(() => load(true))

/** A short readable summary of what changed. */
function summary(e: Entry): string {
  const d = e.detail
  if (!d) return ''
  if (e.action === 'player.credit' || e.action === 'player.debit') {
    return `${signedCoins(Number(d.amount))} coins${d.note ? ` · ${d.note}` : ''}`
  }
  if (e.action === 'team.add') return `as ${d.role}`
  return Object.entries(d)
    .filter(([, v]) => v && typeof v === 'object' && 'to' in (v as object))
    .map(([k, v]) => `${k.replaceAll('_', ' ')}: ${JSON.stringify((v as { to: unknown }).to)}`)
    .join(' · ')
}
</script>

<template>
  <div class="container section-head">
    <div>
      <h1>Activity</h1>
      <p class="desc">Every change made in the admin portal, with who made it.</p>
    </div>
    <button class="btn" :disabled="loading" @click="load(true)"><Icon name="refresh" />Reload</button>
  </div>

  <div class="container">
    <div class="table-wrap">
      <table v-if="rows.length" class="table">
        <thead><tr><th>What</th><th class="hide-sm">Who</th><th>When</th></tr></thead>
        <tbody>
          <tr v-for="e in rows" :key="e.id">
            <td>
              {{ ACTIONS[e.action] ?? e.action }}<template v-if="e.target">: <b style="font-weight: 500">{{ e.target }}</b></template>
              <small v-if="summary(e)" class="muted" style="display: block; white-space: normal">{{ summary(e) }}</small>
              <small class="muted show-sm">{{ e.admin_email ?? 'command line' }}</small>
            </td>
            <td class="hide-sm">{{ e.admin_email ?? 'command line' }}</td>
            <td class="muted" :title="dateTime(e.created_at)">{{ relative(e.created_at) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-else-if="loading" class="empty"><span class="spinner" style="margin: 0 auto" /></div>
      <div v-else class="empty"><b>Nothing yet</b>Changes to rules, rooms, players and admins show up here.</div>
    </div>
    <div v-if="more && rows.length" class="pager">
      <span />
      <button class="btn" :disabled="loading" @click="load()">Load more</button>
    </div>
  </div>
</template>
