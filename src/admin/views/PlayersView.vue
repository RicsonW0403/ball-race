<script setup lang="ts">
// Guest players and their demo-coin wallets. Open one for their ledger and bets.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '../components/Icon.vue'
import { api } from '../api'
import { call } from '../store'
import { navigate, route } from '../router'
import { coins, int, relative } from '../format'

interface PlayerRow {
  id: string
  name: string
  balance: number
  created_at: number
  last_seen_at: number
  /** signed in with an account (Neon Auth) rather than a guest */
  account?: boolean
}

const LIMIT = 25
const q = ref(route.value.query.q ?? '')
const page = ref(0)
const data = ref<{ players: PlayerRow[]; count: number } | null>(null)
const loading = ref(false)

async function load() {
  loading.value = true
  const params = new URLSearchParams({ limit: String(LIMIT), offset: String(page.value * LIMIT) })
  if (q.value.trim()) params.set('q', q.value.trim())
  const r = await call(() => api.get<{ players: PlayerRow[]; count: number }>(`/api/admin/players?${params}`))
  loading.value = false
  if (r) data.value = r
}

let debounce: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(debounce)
  debounce = setTimeout(() => (page.value === 0 ? load() : (page.value = 0)), 250)
})
watch(page, load)
onBeforeUnmount(() => clearTimeout(debounce))
load()

const rows = computed(() => data.value?.players ?? [])
const pages = computed(() => Math.max(1, Math.ceil((data.value?.count ?? 0) / LIMIT)))
const online = (p: PlayerRow) => Date.now() - p.last_seen_at < 5 * 60 * 1000
</script>

<template>
  <div class="container section-head">
    <div>
      <h1>Players</h1>
      <p class="desc">Guest players and their demo coins. Open a player to see every coin in and out, and credit or debit them.</p>
    </div>
    <button class="btn" :disabled="loading" @click="load"><Icon name="refresh" />Reload</button>
  </div>

  <div class="container">
    <div class="toolbar">
      <div />
      <label class="search">
        <Icon name="search" />
        <input v-model="q" class="input" type="search" placeholder="Search name or id" aria-label="Search players" />
      </label>
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr>
            <th>Player</th>
            <th class="num">Coins</th>
            <th class="hide-sm">Last seen</th>
            <th class="hide-sm">Joined</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in rows" :key="p.id" class="clickable" @click="navigate(`/players/${p.id}`)">
            <td>
              <div class="cell-main">
                <div class="avatar" aria-hidden="true" style="width: 32px; height: 32px; font-size: 13px; flex-shrink: 0">{{ p.name.slice(0, 1).toUpperCase() }}</div>
                <div style="min-width: 0">
                  <b>{{ p.name }}</b>
                  <small class="mono">{{ p.id.slice(0, 8) }} · {{ p.account ? 'account' : 'guest' }}</small>
                </div>
                <span v-if="online(p)" class="status green hide-sm">Online</span>
              </div>
            </td>
            <td class="num">{{ coins(p.balance) }}</td>
            <td class="hide-sm">{{ relative(p.last_seen_at) }}</td>
            <td class="hide-sm muted">{{ new Date(p.created_at).toLocaleDateString() }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="loading && !rows.length" class="empty"><span class="spinner" style="margin: 0 auto" /></div>
      <div v-else-if="!rows.length" class="empty">
        <b>{{ q ? 'No players found' : 'No players yet' }}</b>
        {{ q ? 'Try a different search.' : 'A guest player is created the first time someone opens the game.' }}
      </div>
    </div>
    <div class="pager">
      <span>{{ data?.count ? page * LIMIT + 1 : 0 }} – {{ Math.min(data?.count ?? 0, (page + 1) * LIMIT) }} of {{ int(data?.count ?? 0) }} players</span>
      <div class="btn-row">
        <span class="muted">{{ page + 1 }} of {{ pages }}</span>
        <button class="btn" :disabled="page === 0" @click="page--">Prev</button>
        <button class="btn" :disabled="page >= pages - 1" @click="page++">Next</button>
      </div>
    </div>
  </div>
</template>
