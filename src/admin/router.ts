// Hash router: #/rooms/3 → { name: 'room', params: { id: '3' } }. No dependency needed for a
// handful of pages.

import { computed, ref } from 'vue'

export type RouteName = 'overview' | 'room' | 'rules' | 'players' | 'player' | 'activity' | 'team'

const ROUTES: { name: RouteName; pattern: RegExp }[] = [
  { name: 'overview', pattern: /^\/?$/ },
  { name: 'room', pattern: /^\/rooms\/([^/]+)\/?$/ },
  { name: 'rules', pattern: /^\/rules\/?$/ },
  { name: 'players', pattern: /^\/players\/?$/ },
  { name: 'player', pattern: /^\/players\/([^/]+)\/?$/ },
  { name: 'activity', pattern: /^\/activity\/?$/ },
  { name: 'team', pattern: /^\/team\/?$/ },
]

const hash = ref(location.hash)
window.addEventListener('hashchange', () => {
  hash.value = location.hash
  window.scrollTo(0, 0)
})

export const route = computed(() => {
  const [rawPath, search = ''] = hash.value.replace(/^#/, '').split('?')
  let path = rawPath
  try {
    path = decodeURIComponent(rawPath)
  } catch {
    // Malformed escape in the address bar: match it as typed.
  }
  const query = Object.fromEntries(new URLSearchParams(search))
  for (const r of ROUTES) {
    const m = path.match(r.pattern)
    if (m) return { name: r.name, params: { id: m[1] ?? '' }, query }
  }
  return { name: 'overview' as RouteName, params: { id: '' }, query }
})

export function navigate(path: string) {
  location.hash = path
}

export const href = (path: string) => `#${path}`

/** Name shown in the breadcrumb for detail pages that load their own data. */
export const detailTitle = ref('')
