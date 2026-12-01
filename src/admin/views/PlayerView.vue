<script setup lang="ts">
// One player: balance, every ledger entry, recent bets, and credit/debit for admins.
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import Icon from '../components/Icon.vue'
import Drawer from '../components/Drawer.vue'
import { api } from '../api'
import { call, can, toast } from '../store'
import { detailTitle, href } from '../router'
import { coins, dateTime, marbleName, relative, signedCoins } from '../format'

interface Detail {
  player: { id: string; name: string; balance: number; created_at: number; last_seen_at: number }
  ledger: { id: number; amount: number; balance_after: number; reason: string; round_id: string | null; admin_email: string | null; note: string | null; created_at: number }[]
  bets: { id: string; room_id: string; room_name: string; round_number: number; ball: string; amount: number; payout: number; place: number | null; status: string; created_at: number }[]
}

const props = defineProps<{ id: string }>()
const data = ref<Detail | null>(null)
const missing = ref(false)

const REASONS: Record<string, string> = {
  signup: 'Starting coins',
  bet: 'Bet',
  refund: 'Refund',
  payout: 'Payout',
  jackpot: 'Jackpot',
  admin: 'Admin adjustment',
}
const BET_STATUS: Record<string, string> = { open: 'orange', won: 'green', lost: '', refunded: 'blue' }

async function load() {
  try {
    data.value = await api.get<Detail>(`/api/admin/players/${props.id}`)
    detailTitle.value = data.value.player.name
  } catch {
    missing.value = true
  }
}
onMounted(load)
onBeforeUnmount(() => (detailTitle.value = ''))

const adjOpen = ref(false)
const adj = reactive({ amount: '', note: '' })
const saving = ref(false)
async function saveAdjust() {
  const amount = Number(adj.amount)
  if (!amount) return
  saving.value = true
  const r = await call(() => api.post<{ balance: number }>(`/api/admin/players/${props.id}/adjust`, { amount, note: adj.note.trim() || undefined }))
  saving.value = false
  if (r) {
    toast(`Balance is now ${coins(r.balance)} coins`)
    adjOpen.value = false
    Object.assign(adj, { amount: '', note: '' })
    load()
  }
}
</script>

<template>
  <div v-if="missing" class="container empty"><b>No such player</b></div>
  <div v-else-if="!data" class="container empty"><span class="spinner" style="margin: 0 auto" /></div>
  <template v-else>
    <div class="container section-head">
      <div>
        <h1>{{ data.player.name }}</h1>
        <p class="desc"><span class="mono">{{ data.player.id }}</span> · joined {{ dateTime(data.player.created_at) }} · last seen {{ relative(data.player.last_seen_at) }}</p>
      </div>
      <button v-if="can('admin')" class="btn" @click="adjOpen = true"><Icon name="coins" />Credit or debit</button>
    </div>

    <div class="grid-tiles">
      <div class="container tile">
        <div class="label"><Icon name="coins" />Balance</div>
        <div class="value">{{ coins(data.player.balance) }}</div>
        <div class="sub">demo coins</div>
      </div>
    </div>

    <div class="two-col">
      <div>
        <div class="container">
          <div class="section-head"><div><h2>Ledger</h2><p class="desc">Every change to their balance, newest first (last 50).</p></div></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>What</th><th class="num">Amount</th><th class="num">Balance</th><th class="hide-sm">When</th></tr></thead>
              <tbody>
                <tr v-for="l in data.ledger" :key="l.id">
                  <td>
                    {{ REASONS[l.reason] ?? l.reason }}
                    <small v-if="l.reason === 'admin'" class="muted" style="display: block">by {{ l.admin_email ?? 'command line' }}{{ l.note ? ` · ${l.note}` : '' }}</small>
                    <small v-else-if="l.note" class="muted" style="display: block">{{ l.note }}</small>
                  </td>
                  <td class="num" :class="l.amount > 0 ? 'pos' : 'neg'">{{ signedCoins(l.amount) }}</td>
                  <td class="num">{{ coins(l.balance_after) }}</td>
                  <td class="hide-sm muted">{{ dateTime(l.created_at) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div>
        <div class="container">
          <div class="section-head"><div><h2>Recent bets</h2></div></div>
          <div class="table-wrap">
            <table v-if="data.bets.length" class="table">
              <tbody>
                <tr v-for="b in data.bets" :key="b.id">
                  <td>
                    <b style="font-weight: 500">{{ marbleName(b.ball) }}</b>
                    <small class="muted" style="display: block"><a :href="href(`/rooms/${b.room_id}`)">{{ b.room_name }}</a> · round {{ b.round_number }}{{ b.place ? ` · came ${b.place}` : '' }}</small>
                  </td>
                  <td class="num">
                    {{ coins(b.amount) }}
                    <small style="display: block"><span class="status" :class="BET_STATUS[b.status]">{{ b.status === 'won' ? `won ${coins(b.payout)}` : b.status }}</span></small>
                  </td>
                </tr>
              </tbody>
            </table>
            <div v-else class="empty"><b>No bets yet</b></div>
          </div>
        </div>
      </div>
    </div>
  </template>

  <Drawer v-if="adjOpen" title="Credit or debit coins" :saving="saving" :disabled="!Number(adj.amount)" @close="adjOpen = false" @save="saveAdjust">
    <div class="form-stack">
      <div class="field">
        <label for="adj-amount">Coins</label>
        <input id="adj-amount" v-model="adj.amount" class="input" inputmode="decimal" placeholder="e.g. 500 to credit, -200 to debit" />
        <span class="hint">Positive adds coins, negative takes them away. A balance can’t go below zero. Recorded in their ledger with your name.</span>
      </div>
      <div class="field">
        <label for="adj-note">Note (optional)</label>
        <input id="adj-note" v-model="adj.note" class="input" maxlength="200" placeholder="Why" />
      </div>
    </div>
  </Drawer>
</template>
