// The page's pure helpers for platform mode: the launch token taken out of the URL, and the hub bridge's two messages.
// (remote.js loads three.js and the DOM, so launchFrom lives in src/launch.js and remote.js re-exports it.)
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JS module
import { dropToken, launchFrom, storedFallback, modeOf, SESSION_KEY, storedToken, storeToken, unavailableLink } from '../src/launch.js'
// @ts-expect-error plain JS module
import { closeToHub, inHub, notifyBalance, notifyLoading, readyWhenDrawn } from '../src/hub-bridge.js'

describe('client mode', () => {
  it('launchFrom takes the token out of the query', () => {
    expect(launchFrom('?launch=abc&ts=2')).toEqual({ launch: 'abc', rest: '?ts=2' })
    expect(launchFrom('?ts=2')).toEqual({ launch: null, rest: '?ts=2' })
    expect(launchFrom('?launch=abc')).toEqual({ launch: 'abc', rest: '' })
    expect(launchFrom('')).toEqual({ launch: null, rest: '' })
    expect(SESSION_KEY).toBe('marble-derby-session')
  })

  it('storedFallback: the stored session only for a page load without ?launch=', () => {
    expect(storedFallback(null, 'old')).toBe('old')
    expect(storedFallback(null, null)).toBeNull()
    expect(storedFallback('abc', 'someone-elses')).toBeNull()
  })

  it('hub bridge posts only when framed, only to the hub origin', () => {
    const sent: unknown[] = []
    const framed = { parent: { postMessage: (m: unknown, o: string) => sent.push([m, o]) } } as any
    notifyBalance('https://hub.example.com/x', framed); closeToHub('https://hub.example.com', framed)
    expect(sent).toEqual([[{ type: 'hub:balance' }, 'https://hub.example.com'], [{ type: 'hub:close' }, 'https://hub.example.com']])
    const top = {} as any; top.parent = top
    notifyBalance('https://hub.example.com', top); expect(sent).toHaveLength(2)
    expect([inHub(framed), inHub(top)]).toEqual([true, false])
  })

  it('hub bridge sends nothing without a hub address', () => {
    const sent: unknown[] = []
    const framed = { parent: { postMessage: (m: unknown, o: string) => sent.push([m, o]) } } as any
    notifyBalance(null as any, framed); closeToHub('not a url', framed)
    expect(sent).toEqual([])
  })

  it('modeOf: the game in platform mode, unavailable when the platform has no game, local only without the platform', () => {
    expect(modeOf({ platform: true, game: true })).toBe('remote')
    expect(modeOf({ platform: true, game: false }, { hasLaunch: true })).toBe('unavailable')
    expect(modeOf({ platform: true, game: false }, { framed: true })).toBe('unavailable')
    expect(modeOf({ platform: true, game: false })).toBe('unavailable')
    expect(modeOf({ platform: false, game: false })).toBe('local')
  })

  it('modeOf: inside the hub (framed or launched) the page is never local: only the running game, else unavailable', () => {
    for (const where of [{ framed: true }, { hasLaunch: true }, { framed: true, hasLaunch: true }]) {
      expect(modeOf({ platform: true, game: true }, where)).toBe('remote')
      expect(modeOf({ platform: false, game: false }, where)).toBe('unavailable')   // a platform deploy whose database is down
      expect(modeOf({ platform: true, game: false }, where)).toBe('unavailable')
      expect(modeOf({ ok: false }, where)).toBe('unavailable')
      expect(modeOf(null, where)).toBe('unavailable')
    }
  })

  it('modeOf: no status (an error, a 429) is local only outside the hub', () => {
    expect(modeOf(null)).toBe('local')   // no server: a static preview
    expect(modeOf(null, { framed: true })).toBe('unavailable')
    expect(modeOf(null, { hasLaunch: true })).toBe('unavailable')
    expect(modeOf(null, { framed: true, hasLaunch: true })).toBe('unavailable')
  })

  it('modeOf: ?mode=local is honoured only outside the hub', () => {
    expect(modeOf({ platform: true, game: true }, { forceLocal: true })).toBe('local')
    expect(modeOf(null, { forceLocal: true })).toBe('local')
    expect(modeOf({ platform: true, game: true }, { forceLocal: true, framed: true })).toBe('remote')
    expect(modeOf({ platform: true, game: true }, { forceLocal: true, hasLaunch: true })).toBe('remote')
    expect(modeOf(null, { forceLocal: true, framed: true })).toBe('unavailable')
    expect(modeOf({ platform: true, game: false }, { forceLocal: true, hasLaunch: true })).toBe('unavailable')
  })

  it('the session token is kept even when storage is blocked', () => {
    const store = new Map<string, string>()
    const ok = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } }
    expect(storeToken('t1', ok)).toBe(true)
    expect(storedToken(ok)).toBe('t1')
    dropToken('other', ok); expect(storedToken(ok)).toBe('t1')   // a newer session (another tab) stays
    dropToken('t1', ok); expect(storedToken(ok)).toBe(null)
    const throwing = { localStorage: { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') } } }
    const denied = { get localStorage(): never { throw new Error('SecurityError') } }
    for (const w of [throwing, denied]) {
      expect(storeToken('t2', w)).toBe(false)
      expect(storedToken(w)).toBe(null)
      expect(() => dropToken('t2', w)).not.toThrow()
    }
  })

  it('unavailable: with the hub known, its button goes to the hub and the launch token goes; without, "Try again" keeps the launch', () => {
    expect(unavailableLink('https://hub.example.com', 'https://game.example.com/?launch=abc#room=2'))
      .toEqual({ href: 'https://hub.example.com', text: 'Go to MINI GAMES', toHub: true, stripLaunch: true })
    // no readable status: nothing is final yet, so the launch token stays in the address and in the retry
    expect(unavailableLink(null, 'https://game.example.com/?launch=abc&x=1#room=2'))
      .toEqual({ href: 'https://game.example.com/?launch=abc&x=1#room=2', text: 'Try again', toHub: false, stripLaunch: false })
  })
})

/** A framed window whose animation frames, fonts and load event are stepped by the test. */
function startingWin() {
  const sent: [unknown, string][] = []
  let frames: (() => void)[] = []
  let fontsIn = () => {}
  let loaded = () => {}
  const win = {
    parent: { postMessage: (m: unknown, o: string) => void sent.push([m, o]) },
    requestAnimationFrame: (f: () => void) => frames.push(f),
    addEventListener: (_: string, f: () => void) => { loaded = f },
    document: { readyState: 'complete', fonts: { ready: new Promise<void>(r => { fontsIn = r }) } },
  }
  const settle = () => new Promise(r => setTimeout(r))
  const draw = async (n: number) => { for (let i = 0; i < n; i++) { const now = frames; frames = []; now.forEach(f => f()); await settle() } }
  return { win, sent, draw, fontsIn: () => { fontsIn(); return settle() }, load: () => { loaded(); return settle() } }
}

describe('the hub loading scene', () => {
  it('hub:loading goes out at once; hub:ready only once the fonts are in and the picture is drawn', async () => {
    const s = startingWin()
    notifyLoading('https://hub.test/x', s.win as never)
    expect(s.sent).toEqual([[{ type: 'hub:loading' }, 'https://hub.test']])
    void readyWhenDrawn('https://hub.test/x', s.win as never)
    await s.draw(5)
    expect(s.sent).toHaveLength(1) // the fonts are still on their way
    await s.fontsIn()
    expect(s.sent).toHaveLength(1) // not drawn with them yet
    await s.draw(2)
    expect(s.sent[1]).toEqual([{ type: 'hub:ready' }, 'https://hub.test'])
  })

  it('outside the hub neither is sent, and nothing waits', async () => {
    const s = startingWin()
    const top = { ...s.win } as Record<string, unknown>
    top.parent = top
    notifyLoading('https://hub.test', top as never)
    await readyWhenDrawn('https://hub.test', top as never)
    expect(s.sent).toEqual([])
  })
})
