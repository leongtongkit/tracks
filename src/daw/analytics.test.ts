import { describe, expect, test } from 'vitest'
import { Analytics, UiTracker, isSongInProgress, readConsent, type AnalyticsEnv, type Props } from './analytics'
import { demoSong } from './persist'

function harness(choice: boolean | null) {
  const store = new Map<string, string>()
  if (choice !== null) store.set('jfound_cookie_consent', JSON.stringify({ v: 2, analytics: choice }))
  const sent: [string, Props | undefined][] = []
  let zaraz: { track(n: string, p?: Props): void; consent?: { APIReady?: boolean } } | undefined
  let consentCb: (a: boolean) => void = () => {}
  let readyCb: () => void = () => {}
  const timers: (() => void)[] = []
  const env: AnalyticsEnv = {
    storage: { getItem: k => store.get(k) ?? null },
    zaraz: () => zaraz,
    onConsent: cb => (consentCb = cb),
    onZarazReady: cb => (readyCb = cb),
    later: cb => void timers.push(cb),
  }
  const a = new Analytics(env)
  return {
    a,
    sent,
    loadZaraz(apiReady = true) {
      zaraz = { track: (n, p) => void sent.push([n, p]), consent: { APIReady: apiReady } }
    },
    // Zaraz's placeholder: track() exists, its consent API doesn't yet
    loadZarazPlaceholder() {
      zaraz = { track: (n, p) => void sent.push([n, p]) }
    },
    choose(analytics: boolean) {
      consentCb(analytics)
    },
    zarazReady() {
      if (zaraz) zaraz.consent = { APIReady: true }
      readyCb()
    },
    runTimers() {
      while (timers.length) timers.shift()!()
    },
  }
}

describe('studio analytics respect the privacy choice', () => {
  test('nothing is sent before the visitor chooses', () => {
    const h = harness(null)
    h.loadZaraz()
    h.a.track('studio_open')
    h.runTimers()
    expect(h.sent).toEqual([])
  })

  test('events wait for Allow, then go out in order', () => {
    const h = harness(null)
    h.loadZaraz()
    h.a.track('studio_open')
    h.a.track('export_audio', { format: 'wav' })
    h.choose(true)
    h.runTimers()
    expect(h.sent).toEqual([
      ['studio_open', undefined],
      ['export_audio', { format: 'wav' }],
    ])
  })

  test('Decline drops the queue and later events', () => {
    const h = harness(null)
    h.loadZaraz()
    h.a.track('studio_open')
    h.choose(false)
    h.runTimers()
    h.a.track('project_save')
    h.runTimers()
    expect(h.sent).toEqual([])
  })

  test('a visitor who declined earlier sends nothing', () => {
    const h = harness(false)
    h.loadZaraz()
    h.a.track('studio_open')
    h.runTimers()
    expect(h.sent).toEqual([])
  })

  test('a visitor who allowed earlier is counted once Zaraz is ready', () => {
    const h = harness(true)
    h.a.track('studio_open') // Zaraz script not loaded yet
    h.runTimers()
    expect(h.sent).toEqual([])
    h.loadZaraz(false) // loaded, consent API not ready
    h.runTimers()
    expect(h.sent).toEqual([])
    h.zarazReady()
    h.runTimers()
    expect(h.sent).toEqual([['studio_open', undefined]])
  })

  test("an event sent while Zaraz is still loading waits for its consent API, so GA4 doesn't drop it", () => {
    const h = harness(true)
    h.loadZarazPlaceholder()
    h.a.track('sheet_open', { from: 'saved' })
    h.runTimers()
    expect(h.sent).toEqual([])
    h.zarazReady()
    h.runTimers()
    expect(h.sent).toEqual([['sheet_open', { from: 'saved' }]])
  })

  test('once() counts an event a single time per page load', () => {
    const h = harness(true)
    h.loadZaraz()
    h.a.once('first_note')
    h.a.once('first_note')
    expect(h.sent).toEqual([['first_note', undefined]])
  })
})

describe('readConsent', () => {
  test('reads the stored choice and tolerates junk', () => {
    expect(readConsent({ getItem: () => JSON.stringify({ analytics: true }) })).toBe(true)
    expect(readConsent({ getItem: () => JSON.stringify({ analytics: false }) })).toBe(false)
    expect(readConsent({ getItem: () => null })).toBe(null)
    expect(readConsent({ getItem: () => '{not json' })).toBe(null)
  })
})

describe('isSongInProgress', () => {
  test('no saved session, or the untouched demo, is not a song in progress', () => {
    expect(isSongInProgress(null, demoSong())).toBe(false)
    expect(isSongInProgress(demoSong(), demoSong())).toBe(false)
  })

  test('a saved demo with a note added is a song in progress', () => {
    const saved = demoSong()
    saved.tracks[0].clips[0].notes.push({ start: 31, dur: 0.25, pitch: 40, vel: 0.8 })
    expect(isSongInProgress(saved, demoSong())).toBe(true)
  })
})

describe('ecommerce analytics', () => {
  test('shares consent and ordering with track, waiting for the consent API', () => {
    let choice: (allowed: boolean) => void = () => {}
    let ready: () => void = () => {}
    let apiReady = false
    const calls: unknown[] = []
    const timers: (() => void)[] = []
    const a = new Analytics({
      storage: { getItem: () => null },
      zaraz: () => ({ track: (name, props) => calls.push(['track', name, props]), ecommerce: (name, props) => calls.push(['ecommerce', name, props]), consent: { APIReady: apiReady } }),
      onConsent: cb => { choice = cb }, onZarazReady: cb => { ready = cb }, later: cb => { timers.push(cb) },
    })
    a.track('before')
    a.ecommerce('Checkout Started', { value: 5, products: [{ product_id: 'coffee' }] })
    a.track('after')
    expect(calls).toEqual([])
    choice(true)
    timers.shift()?.()
    expect(calls).toEqual([])
    apiReady = true
    ready()
    while (timers.length) timers.shift()?.()
    expect(calls).toEqual([['track', 'before', undefined], ['ecommerce', 'Checkout Started', { value: 5, products: [{ product_id: 'coffee' }] }], ['track', 'after', undefined]])
  })
  test('drops ecommerce on decline', () => {
    const h = harness(null)
    h.loadZaraz()
    h.a.ecommerce('Checkout Started', { value: 5 })
    h.choose(false)
    h.runTimers()
    h.a.ecommerce('Order Completed', { value: 5 })
    expect(h.sent).toEqual([])
  })
  test('falls back to flattened GA4 events', () => {
    const h = harness(true)
    h.loadZaraz()
    h.a.ecommerce('Checkout Started', { value: 5, currency: 'USD', where: 'studio', products: [{ product_id: 'coffee' }] })
    h.a.ecommerce('Order Completed', { order_id: 'cs_test_abc', revenue: 10, value: 10, currency: 'USD', products: [] })
    expect(h.sent).toEqual([['begin_checkout', { value: 5, currency: 'USD' }], ['purchase', { transaction_id: 'cs_test_abc', value: 10, currency: 'USD' }]])
  })
})

describe('UI tracking', () => {
  test('validates, deduplicates and caps events', async () => {
    const { UiTracker } = await import('./analytics')
    const events: [string, Props][] = []
    let now = 0
    const tracker = new UiTracker((name, props) => events.push([name, props]), () => now)
    tracker.click('toolbar.save', 'click')
    tracker.click('toolbar.save', 'key')
    tracker.click('track.mute', 'click')
    expect(events).toEqual([
      ['ui_click', { control: 'toolbar.save', area: 'toolbar', method: 'click' }],
      ['ui_click', { control: 'track.mute', area: 'track', method: 'click' }],
    ])
    now = 1000
    tracker.click('toolbar.save', 'click')
    expect(events).toHaveLength(3)
    tracker.feature('knob', 'change', 'drag', { control: 'instrument.osc1_wave.saw', count: 0 })
    tracker.feature('knob', 'change', 'drag', { control: 'instrument.osc1_wave.saw' })
    expect(events).toHaveLength(4)
    // the same knob by another input method is a separate use
    tracker.feature('knob', 'change', 'key', { control: 'instrument.osc1_wave.saw' })
    expect(events).toHaveLength(5)
    for (const value of ['toolbar.My Song', 'Toolbar.save', 'toolbar.save; drop', 'lyrics.hello', 'a'.repeat(80)]) tracker.click(value, 'click')
    tracker.feature('bad word', 'change', 'click')
    tracker.feature('text', 'bad action', 'click')
    tracker.feature('text', 'edit', 'click', { count: 1.5 })
    tracker.feature('text', 'edit', 'click', { count: -1 })
    tracker.feature('text', 'edit', 'click', { name: 'x' } as never)
    tracker.click('toolbar.save', 'unknown')
    expect(events).toHaveLength(5)
    const capped: [string, Props][] = []
    const limit = new UiTracker((name, props) => capped.push([name, props]), () => 0)
    for (let i = 0; i < 305; i++) limit.click(`track.button_${i}`, 'click')
    expect(capped).toHaveLength(301)
    expect(capped[300]).toEqual(['ui_cap_reached', { cap: 300 }])
    for (const [, props] of [...events, ...capped]) for (const value of Object.values(props)) {
      if (typeof value === 'string') expect(value).toMatch(/^[a-z0-9_.]+$/)
    }
  })

  test('UI events respect declined consent', async () => {
    const { UiTracker } = await import('./analytics')
    const h = harness(false)
    h.loadZaraz()
    const tracker = new UiTracker((name, props) => h.a.track(name, props), () => 0)
    tracker.click('toolbar.save', 'click')
    tracker.feature('text', 'edit', 'key', { control: 'sheet.text' })
    expect(h.sent).toEqual([])
  })
})

test('button counts never crowd named events out of the queue before the visitor chooses', () => {
  const h = harness(null)
  for (let i = 0; i < 40; i++) h.a.track('ui_click', { control: 'toolbar.b' + i, area: 'toolbar', method: 'click' })
  for (let i = 0; i < 25; i++) h.a.track('first_note')
  h.loadZaraz()
  h.choose(true)
  h.runTimers()
  expect(h.sent.filter(([n]) => n === 'ui_click')).toHaveLength(30)
  expect(h.sent.filter(([n]) => n === 'first_note')).toHaveLength(20)
})

test('the same feature from two input methods is counted for each', () => {
  const sent: [string, Props][] = []
  const t = new UiTracker((n, p) => void sent.push([n, p]), () => 0)
  t.feature('live_keys', 'play', 'key', { count: 12 })
  t.feature('live_keys', 'play', 'midi', { count: 30 })
  t.feature('live_keys', 'play', 'midi', { count: 30 })
  expect(sent.map(([, p]) => p.method)).toEqual(['key', 'midi'])
})
