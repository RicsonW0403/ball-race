// The page's pure helpers for platform mode: the launch token taken out of the URL, and the hub bridge's two messages.
// (remote.js loads three.js and the DOM, so launchFrom lives in src/launch.js and remote.js re-exports it.)
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JS module
import { launchFrom, SESSION_KEY } from '../src/launch.js'
// @ts-expect-error plain JS module
import { closeToHub, inHub, notifyBalance } from '../src/hub-bridge.js'

describe('client mode', () => {
  it('launchFrom takes the token out of the query', () => {
    expect(launchFrom('?launch=abc&ts=2')).toEqual({ launch: 'abc', rest: '?ts=2' })
    expect(launchFrom('?ts=2')).toEqual({ launch: null, rest: '?ts=2' })
    expect(launchFrom('?launch=abc')).toEqual({ launch: 'abc', rest: '' })
    expect(launchFrom('')).toEqual({ launch: null, rest: '' })
    expect(SESSION_KEY).toBe('marble-derby-session')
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
})
