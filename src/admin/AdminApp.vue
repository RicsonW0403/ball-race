<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import Icon from './components/Icon.vue'
import LoginView from './views/LoginView.vue'
import OverviewView from './views/OverviewView.vue'
import RoomView from './views/RoomView.vue'
import RulesView from './views/RulesView.vue'
import PlayersView from './views/PlayersView.vue'
import PlayerView from './views/PlayerView.vue'
import ActivityView from './views/ActivityView.vue'
import TeamView from './views/TeamView.vue'
import { admin, can, checkSession, logout } from './store'
import { detailTitle, href, route } from './router'
import { ROLE_LABEL } from './format'

const NAV = computed(() => [
  { group: '', items: [{ name: 'overview', label: 'Rooms', icon: 'home' as const, path: '/' }] },
  {
    group: 'Game',
    items: [
      { name: 'rules', label: 'Game rules', icon: 'dice' as const, path: '/rules' },
      { name: 'players', label: 'Players', icon: 'users' as const, path: '/players' },
    ],
  },
  {
    group: 'Settings',
    items: [
      { name: 'activity', label: 'Activity', icon: 'history' as const, path: '/activity' },
      ...(can('owner') ? [{ name: 'team', label: 'Team', icon: 'lock' as const, path: '/team' }] : []),
    ],
  },
])

const TITLES: Record<string, string> = {
  overview: 'Rooms',
  room: 'Rooms',
  rules: 'Game rules',
  players: 'Players',
  player: 'Players',
  activity: 'Activity',
  team: 'Team',
}

const menuOpen = ref(false)
watch(route, () => (menuOpen.value = false))

const crumbs = computed(() => {
  const r = route.value
  if (r.name === 'room') return [{ label: 'Rooms', path: '/' }, { label: detailTitle.value || 'Room' }]
  if (r.name === 'player') return [{ label: 'Players', path: '/players' }, { label: detailTitle.value || 'Player' }]
  return [{ label: TITLES[r.name] ?? 'Rooms' }]
})
const isActive = (name: string) =>
  route.value.name === name || (name === 'overview' && route.value.name === 'room') || (name === 'players' && route.value.name === 'player')

watch(crumbs, (c) => (document.title = `${c.at(-1)?.label} · Marble Derby Admin`), { immediate: true })
onMounted(checkSession)

</script>

<template>
  <div v-if="!admin.checked" class="center-screen"><span class="spinner" /></div>

  <div v-else-if="!admin.available" class="center-screen">
    <div class="login">
      <div class="brand-mark"><span /></div>
      <div style="text-align: center">
        <h1>Admin is off</h1>
        <p class="desc" style="margin-top: 6px">{{ admin.unavailableReason }}</p>
        <p class="desc" style="margin-top: 6px">
          The admin portal needs the database: set <code>DATABASE_URL</code> on the server (your <code>.env</code> locally, or Environment in Render) and restart it.
        </p>
      </div>
    </div>
  </div>

  <div v-else-if="!admin.configured && !admin.me" class="center-screen">
    <div class="login">
      <div class="brand-mark"><span /></div>
      <div style="text-align: center">
        <h1>No admin accounts yet</h1>
        <p class="desc" style="margin-top: 6px">
          Set <code>ADMIN_EMAIL</code> on the server and restart it to make that email the first owner, or run
          <code>npm run admin -- add you@example.com</code>. Then sign in here with a Neon Auth account for that email.
        </p>
      </div>
    </div>
  </div>

  <LoginView v-else-if="!admin.me" />

  <div v-else class="shell">
    <aside class="sidebar" :class="{ open: menuOpen }">
      <div class="brand">
        <div class="brand-mark"><span /></div>
        <div>
          <b>Marble Derby</b>
          <small>Admin</small>
        </div>
      </div>
      <nav class="nav">
        <template v-for="g in NAV" :key="g.group">
          <div v-if="g.group" class="nav-label">{{ g.group }}</div>
          <a v-for="item in g.items" :key="item.name" :href="href(item.path)" :class="{ active: isActive(item.name) }">
            <Icon :name="item.icon" />{{ item.label }}
          </a>
        </template>
        <div class="nav-label">Game</div>
        <a href="/" target="_blank" rel="noopener"><Icon name="external" />Open the game</a>
      </nav>
      <div class="sidebar-foot">
        <div class="who">
          <span class="avatar">{{ (admin.me.name || admin.me.email).slice(0, 1).toUpperCase() }}</span>
          <span style="flex: 1; min-width: 0">
            <span style="display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ admin.me.name || admin.me.email }}</span>
            <small class="muted">{{ ROLE_LABEL[admin.me.role] }}</small>
          </span>
        </div>
        <a class="btn transparent" style="width: 100%; justify-content: flex-start" href="#" @click.prevent="logout">
          <Icon name="logout" />Sign out
        </a>
      </div>
    </aside>
    <div v-if="menuOpen" class="overlay" style="z-index: 45" @click="menuOpen = false" />

    <div class="main">
      <header class="topbar">
        <button class="btn transparent icon menu-btn" aria-label="Menu" @click="menuOpen = true"><Icon name="menu" /></button>
        <nav class="crumbs" aria-label="Breadcrumb">
          <template v-for="(c, i) in crumbs" :key="i">
            <Icon v-if="i" name="chevronRight" :size="13" />
            <a v-if="'path' in c && c.path" :href="href(c.path)">{{ c.label }}</a>
            <span v-else class="here">{{ c.label }}</span>
          </template>
        </nav>
        <div class="spacer" />
        <span v-if="!can('admin')" class="badge">Read-only</span>
      </header>

      <main class="page">
        <OverviewView v-if="route.name === 'overview'" />
        <RoomView v-else-if="route.name === 'room'" :id="route.params.id" />
        <RulesView v-else-if="route.name === 'rules'" />
        <PlayersView v-else-if="route.name === 'players'" />
        <PlayerView v-else-if="route.name === 'player'" :id="route.params.id" />
        <ActivityView v-else-if="route.name === 'activity'" />
        <TeamView v-else-if="route.name === 'team' && can('owner')" />
        <div v-else class="container empty"><b>Not available</b>Only owners can manage the team.</div>
      </main>
    </div>
  </div>

  <div class="toasts" aria-live="polite">
    <div v-for="t in admin.toasts" :key="t.id" class="toast" :class="t.kind">
      <Icon :name="t.kind === 'success' ? 'checkCircle' : t.kind === 'error' ? 'alert' : 'info'" />
      <span>{{ t.text }}</span>
    </div>
  </div>
</template>
