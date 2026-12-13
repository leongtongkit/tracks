// The site promises "Decline = no ads are ever requested" (public/ads.js). These
// tests hold the product to that promise: nothing may reach out to Google unless
// the visitor allowed it, and allowing it must take effect in the tab where the
// visitor clicked — not on their next navigation.
//
// consent.js and ads.js are plain <script> IIFEs, so we run them in one vm
// context (they share a "tab") against a DOM stub small enough to read.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import vm from 'node:vm'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const root = (p) => fileURLToPath(new URL('../../' + p, import.meta.url))
const ADS_JS = readFileSync(root('public/ads.js'), 'utf8')
const CONSENT_JS = readFileSync(root('public/consent.js'), 'utf8')
const ADSENSE_HOST = 'pagead2.googlesyndication.com'

function makeEl(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    children: [], attrs: {}, dataset: {}, style: {}, _html: '',
    classList: { add() {}, remove() {} },
    set innerHTML(v) { this._html = v },
    get innerHTML() { return this._html },
    setAttribute(k, v) { this.attrs[k] = String(v) },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null },
    appendChild(c) { this.children.push(c); return c },
    remove() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
  }
}

// One browser tab: consent.js and ads.js loaded into a shared window.
function openTab({ storedConsent = null, eu = false, meta = false, quiet = false, cmp = false, cmpDelay = 0, slot = false } = {}) {
  const store = new Map()
  if (storedConsent !== null) {
    store.set('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: storedConsent }))
  }
  const head = makeEl('head')
  const body = makeEl('body')
  const buttons = {} // consent panel buttons, by selector, with their click handlers
  const listeners = {}
  const docListeners = {}

  const makeBox = () => {
    const box = makeEl('div')
    box.remove = () => { const i = body.children.indexOf(box); if (i !== -1) body.children.splice(i, 1) }
    box.querySelector = (sel) => {
      if (!buttons[sel]) {
        buttons[sel] = { ...makeEl('button'), _click: null }
        buttons[sel].addEventListener = (type, fn) => { if (type === 'click') buttons[sel]._click = fn }
      }
      return buttons[sel]
    }
    return box
  }

  const html = makeEl('html')
  if (eu) html.setAttribute('data-eu', '1')
  const adSlot = makeEl('div')
  adSlot.setAttribute('data-ad-slot', 'landing-mid')
  const metaEl = makeEl('meta')
  metaEl.setAttribute('content', 'ca-pub-4201800488909351')
  let cmpCallback
  const set = vi.fn()
  const showRevocationMessage = vi.fn()
  const ctx = {
    document: {
      readyState: 'complete',
      head, body, documentElement: html,
      currentScript: { hasAttribute: (name) => name === 'data-quiet' && quiet },
      createElement: (tag) => (tag === 'div' ? makeBox() : makeEl(tag)),
      getElementById: (id) => [...head.children, ...body.children].find((el) => el.id === id) || null,
      addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn) },
      // ads.js asks "is adsbygoogle already on the page?" before injecting
      querySelector: (sel) =>
        (sel === 'meta[name="google-adsense-account"]' ? (meta ? metaEl : null) : sel.includes('adsbygoogle')
          ? head.children.find((c) => String(c.src || '').includes('adsbygoogle.js')) || null
          : null),
      querySelectorAll: (sel) => (slot && sel === '.ad-slot' ? [adSlot] : []),
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    setTimeout,
    zaraz: { consent: { APIReady: true, purposes: { a1: { name: 'Analytics' } }, set, sendQueuedEvents() {} } },
    googlefc: { showRevocationMessage },
    location: { pathname: '/blog/' },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ display: 'none' }),
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail } },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn) },
    dispatchEvent(e) { (listeners[e.type] || []).forEach((fn) => fn(e)); return true },
  }
  ctx.window = ctx
  const installCmp = () => { ctx.__tcfapi = (command, version, cb) => { if (command === 'addEventListener' && version === 2) cmpCallback = cb } }
  if (cmp && !cmpDelay) installCmp()
  if (cmp && cmpDelay) setTimeout(installCmp, cmpDelay)
  vm.createContext(ctx)
  vm.runInContext(CONSENT_JS, ctx)
  vm.runInContext(slot ? ADS_JS.replace("'landing-mid': ''", "'landing-mid': '123'") : ADS_JS, ctx)

  return {
    ctx, set, showRevocationMessage, adSlot,
    answer: (data, success = true) => cmpCallback(data, success),
    /** every script URL this tab has asked the network for */
    requestedScripts: () => head.children.map((c) => String(c.src || '')).filter(Boolean),
    adsenseRequested: () => head.children.some((c) => String(c.src || '').includes(ADSENSE_HOST)),
    click: (sel) => buttons[sel]._click(),
    storedConsent: () => store.get('jfound_cookie_consent'),
    /** panels consent.js has put on the page so far */
    panelsShown: () => body.children.filter((c) => String(c._html).includes('cm-yes')).length,
    /** the visitor clicks a "Cookie settings" link (any [data-cookie-settings] element) */
    clickCookieSettings: () => {
      const link = makeEl('a')
      const e = { target: { closest: (sel) => (sel === '[data-cookie-settings]' ? link : null) }, preventDefault() { e.prevented = true } }
      ;(docListeners.click || []).forEach((fn) => fn(e))
      return e
    },
  }
}


describe('European Google consent', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const answer = (granted, eventStatus = 'tcloaded') => ({ gdprApplies: true, eventStatus, purpose: { consents: { 1: granted } } })
  const entry = (tab, kind) => tab.ctx.dataLayer.find((item) => item[1] === kind)

  it('loads one paused tag and defaults to denied while the CMP answers', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true })
    expect(tab.panelsShown()).toBe(0)
    expect(tab.requestedScripts().filter((s) => s.includes(ADSENSE_HOST))).toHaveLength(1)
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(1)
    expect(Array.from(entry(tab, 'default')).slice(0, 2)).toEqual(['consent', 'default'])
    expect({ ...entry(tab, 'default')[2] }).toEqual({ ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied', wait_for_update: 500 })
    tab.answer(answer(true))
    vi.advanceTimersByTime(10000)
    expect(tab.panelsShown()).toBe(0)
  })
  it('grants all purposes and unpauses without storing a choice', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true })
    tab.answer(answer(true))
    expect(tab.set).toHaveBeenLastCalledWith({ a1: true })
    expect({ ...entry(tab, 'update')[2] }).toEqual({ ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' })
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(0)
    expect(tab.storedConsent()).toBeUndefined()
  })
  it('keeps ads paused on decline without filling slots or storing', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true, slot: true })
    tab.answer(answer(false, 'useractioncomplete'))
    expect(tab.set).toHaveBeenLastCalledWith({ a1: false })
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(1)
    expect(tab.ctx.adsbygoogle).toHaveLength(0)
    expect(tab.adSlot.dataset.adFilled).toBeUndefined()
    expect(tab.storedConsent()).toBeUndefined()
  })
  it('repauses on revocation without further slot fills', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true, slot: true })
    tab.answer(answer(true))
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(0)
    const count = tab.ctx.adsbygoogle.length
    expect(count).toBe(1)
    expect(tab.adSlot.dataset.adFilled).toBe('1')
    tab.answer(answer(false, 'useractioncomplete'))
    expect(tab.set).toHaveBeenLastCalledWith({ a1: false })
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(1)
    expect(tab.ctx.adsbygoogle).toHaveLength(count)
  })
  it('falls back when GDPR does not apply and ALLOW unpauses', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true })
    tab.answer({ gdprApplies: false })
    expect(tab.panelsShown()).toBe(1)
    tab.click('.cm-yes')
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(0)
  })
  it('shows the fallback panel once after eight seconds', () => {
    const tab = openTab({ eu: true, meta: true })
    vi.advanceTimersByTime(10000)
    expect(tab.panelsShown()).toBe(1)
  })
  it('applies a stored grant to Zaraz but keeps ads paused after fallback', () => {
    const tab = openTab({ eu: true, meta: true, storedConsent: true })
    vi.advanceTimersByTime(8000)
    expect(tab.set).toHaveBeenLastCalledWith({ a1: true })
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(1)
  })
  it('accepts a late CMP answer and closes the fallback panel', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true, cmpDelay: 20000 })
    vi.advanceTimersByTime(20000)
    expect(tab.panelsShown()).toBe(1)
    tab.answer(answer(true))
    expect(tab.panelsShown()).toBe(0)
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(0)
  })
  it('can find a CMP installed after startup', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true, cmpDelay: 500 })
    vi.advanceTimersByTime(500)
    tab.answer(answer(true))
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(0)
  })
  it('uses the normal panel without a meta tag', () => {
    const tab = openTab({ eu: true })
    expect(tab.panelsShown()).toBe(1)
    expect(tab.adsenseRequested()).toBe(false)
    tab.click('.cm-yes')
    expect(tab.adsenseRequested()).toBe(true)
  })
  it('ignores a stored grant before the CMP answers', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true, storedConsent: true })
    expect(tab.ctx.adsbygoogle.pauseAdRequests).toBe(1)
    expect(tab.set).not.toHaveBeenCalled()
  })
  it('opens Google revocation settings', () => {
    const tab = openTab({ eu: true, meta: true, cmp: true })
    tab.clickCookieSettings()
    expect(tab.showRevocationMessage).toHaveBeenCalledOnce()
    expect(tab.panelsShown()).toBe(0)
  })
  it('does nothing for a quiet European page with a stored grant', () => {
    const tab = openTab({ eu: true, meta: true, quiet: true, storedConsent: true })
    expect(tab.panelsShown()).toBe(0)
    expect(tab.set).not.toHaveBeenCalled()
  })
})

describe('no ad network is contacted without consent', () => {
  it('requests nothing from Google before the visitor answers the panel', () => {
    const tab = openTab()
    expect(tab.requestedScripts()).toEqual([])
    expect(tab.adsenseRequested()).toBe(false)
  })

  it('requests nothing after DECLINE — the promise the panel makes', () => {
    const tab = openTab()
    tab.click('.cm-no')
    expect(tab.adsenseRequested()).toBe(false)
    expect(tab.storedConsent()).toContain('"analytics":false')
  })

  it('requests nothing for a returning visitor who declined earlier', () => {
    expect(openTab({ storedConsent: false }).adsenseRequested()).toBe(false)
  })

  it('loads AdSense for a returning visitor who allowed it', () => {
    expect(openTab({ storedConsent: true }).adsenseRequested()).toBe(true)
  })
})

describe('ALLOW takes effect in the tab that clicked it', () => {
  it('loads AdSense immediately on ALLOW, without a reload', () => {
    const tab = openTab()
    expect(tab.adsenseRequested()).toBe(false) // pre-consent: silent
    tab.click('.cm-yes')
    // 'storage' never fires in the writing tab, so this only passes because
    // consent.js signals its own tab directly.
    expect(tab.adsenseRequested()).toBe(true)
    expect(tab.storedConsent()).toContain('"analytics":true')
  })

  it('loads AdSense exactly once', () => {
    const tab = openTab()
    tab.click('.cm-yes')
    const hits = tab.requestedScripts().filter((s) => s.includes(ADSENSE_HOST))
    expect(hits).toHaveLength(1)
  })
})

describe('Cookie settings reopens the panel so a choice can be changed', () => {
  it('a returning visitor sees no panel until they ask for it', () => {
    const tab = openTab({ storedConsent: true })
    expect(tab.panelsShown()).toBe(0)
    const e = tab.clickCookieSettings()
    expect(e.prevented).toBe(true)
    expect(tab.panelsShown()).toBe(1)
  })

  it('switching ALLOW to DECLINE stores the new choice', () => {
    const tab = openTab({ storedConsent: true })
    tab.clickCookieSettings()
    tab.click('.cm-no')
    expect(tab.storedConsent()).toContain('"analytics":false')
  })

  it('the panel links its Details to this site\'s own privacy page', () => {
    expect(CONSENT_JS).toContain('href="/privacy"')
    expect(CONSENT_JS).not.toContain('jfound.net/privacy-notice')
  })
})

describe('no page hardcodes the ad script', () => {
  // The head tag was the bypass: it ran on first paint, before consent existed.
  // The daily routine clones an existing article as its chrome template, so a
  // single page carrying it again would seed every future post.
  const htmlFiles = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (['node_modules', 'dist', '.git'].includes(name)) continue
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (name.endsWith('.html')) htmlFiles.push(p)
    }
  }
  walk(root('.'))

  it('finds the site HTML to check', () => {
    expect(htmlFiles.length).toBeGreaterThan(30)
  })

  it.each(htmlFiles.map((f) => relative(root('.'), f)))('%s does not embed the ad script', (rel) => {
    expect(readFileSync(root(rel), 'utf8')).not.toContain(ADSENSE_HOST)
  })
})
