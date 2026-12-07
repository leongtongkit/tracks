// public/blog/blog.js renders the hub cards from posts.json — a file written by
// an unattended routine in a public repo. These tests pin the two things that
// makes necessary: every field is escaped, and dates render in UTC.
//
// blog.js is a plain <script> IIFE (not a module), so we run it in a vm context
// with just enough of a DOM to capture what it writes into #post-grid.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, it, expect, beforeAll } from 'vitest'
import { renderPostGrid, prerenderBlogIndex } from '../../scripts/prerender-blog-index.mjs'

// Pin a zone west of UTC so an un-pinned date formatter would slip a day back.
process.env.TZ = 'America/New_York'

const SRC = readFileSync(fileURLToPath(new URL('../../public/blog/blog.js', import.meta.url)), 'utf8')

async function renderHub(posts) {
  let html = ''
  const grid = {
    set innerHTML(v) { html = v },
    get innerHTML() { return html },
  }
  const ctx = {
    document: { getElementById: (id) => (id === 'post-grid' ? grid : null) },
    fetch: async () => ({ json: async () => posts }),
  }
  vm.createContext(ctx)
  vm.runInContext(SRC, ctx)
  await new Promise((r) => setImmediate(r)) // flush the fetch().then() chain
  return html
}

const post = (over = {}) => ({
  slug: 'a-guide', title: 'A guide', dek: 'A dek', date: '2026-07-12',
  tags: ['beats'], readingTime: '5 min read', ...over,
})

describe('blog hub rendering', () => {
  let baseline
  beforeAll(async () => { baseline = await renderHub([post()]) })

  it('renders a card for each post', () => {
    expect(baseline).toContain('class="post-card"')
    expect(baseline).toContain('A guide')
    expect(baseline).toContain('href="/blog/a-guide"')
  })

  describe('escapes untrusted posts.json fields', () => {
    const XSS = '<img src=x onerror="alert(1)">'

    it('escapes a script payload in the title', async () => {
      const html = await renderHub([post({ title: XSS })])
      // The payload survives only as inert text: no live tag, and its quotes are
      // entities, so it cannot open an element or an attribute.
      expect(html).not.toContain('<img')
      expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
    })

    it('escapes markup in the dek', async () => {
      const html = await renderHub([post({ dek: '</p><script>alert(1)</script>' })])
      expect(html).not.toContain('<script>')
      expect(html).toContain('&lt;script&gt;')
    })

    it('escapes markup in tags', async () => {
      const html = await renderHub([post({ tags: ['<b>hot</b>', 'beats'] })])
      expect(html).not.toContain('<b>')
      expect(html).toContain('&lt;b&gt;')
    })

    it('escapes markup in readingTime', async () => {
      const html = await renderHub([post({ readingTime: '<svg onload=alert(1)>' })])
      expect(html).not.toContain('<svg')
      expect(html).toContain('&lt;svg')
    })

    it('does not let a slug break out of the href attribute', async () => {
      const html = await renderHub([post({ slug: '"><script>alert(1)</script>' })])
      expect(html).not.toContain('<script>')
      // the href stays a single quoted attribute value
      expect(html).toMatch(/href="\/blog\/[^"]*"/)
    })

    it('survives non-string field types', async () => {
      const html = await renderHub([post({ title: 42, dek: null, tags: 'not-an-array' })])
      expect(html).toContain('class="post-card"')
      expect(html).toContain('42')
    })
  })

  describe('dates', () => {
    it('renders the post date in UTC, not the viewer zone', () => {
      // TZ is America/New_York: a viewer-zone render of 2026-07-12T00:00:00Z
      // would read "Jul 11, 2026" — a day early, disagreeing with the article.
      expect(baseline).toContain('Jul 12, 2026')
      expect(baseline).not.toContain('Jul 11, 2026')
    })

    it('omits an unparseable date instead of printing "Invalid Date"', async () => {
      const html = await renderHub([post({ date: 'whenever' })])
      expect(html).not.toContain('Invalid Date')
      expect(html).toContain('5 min read')
    })
  })
})

// The build writes the same cards into the served blog/index.html, so crawlers and
// visitors without JavaScript get every guide link. blog.js then replaces the grid's
// innerHTML; if the two renderers ever drift, the page would visibly change on load.
describe('built hub (scripts/prerender-blog-index.mjs)', () => {
  const POSTS = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/blog/posts.json', import.meta.url)), 'utf8'))
  const PAGE = readFileSync(fileURLToPath(new URL('../../public/blog/index.html', import.meta.url)), 'utf8')

  it('writes exactly what blog.js renders for the real posts.json', async () => {
    expect(POSTS.length).toBeGreaterThan(100)
    expect(renderPostGrid(POSTS)).toBe(await renderHub(structuredClone(POSTS)))
  })

  it('matches blog.js on untrusted and malformed fields', async () => {
    const odd = [
      post({ title: '<img src=x onerror="alert(1)">', dek: '</p><script>x</script>', date: '2026-01-02' }),
      post({ slug: '"><script>alert(1)</script>', tags: ['<b>hot</b>', "it's"], date: '2026-03-04' }),
      post({ title: 42, dek: null, tags: 'not-an-array', readingTime: '<svg onload=alert(1)>', date: 'whenever' }),
      post({ slug: null, date: '2026-03-04' }),
    ]
    expect(renderPostGrid(odd)).toBe(await renderHub(structuredClone(odd)))
    expect(renderPostGrid('not-an-array')).toBe(await renderHub('not-an-array'))
  })

  it('fills the empty #post-grid of the hub page with a link to every guide, newest first', () => {
    const html = prerenderBlogIndex(PAGE, POSTS)
    const hrefs = [...html.matchAll(/<a class="post-card" href="(\/blog\/[^"]+)"/g)].map((m) => m[1])
    expect(hrefs).toHaveLength(POSTS.length)
    const newest = POSTS.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]
    expect(hrefs[0]).toBe('/blog/' + newest.slug)
    // only the grid changed
    expect(html.replace(renderPostGrid(POSTS), '')).toBe(PAGE)
  })

  it('refuses a page whose grid is missing or already filled', () => {
    expect(() => prerenderBlogIndex('<main></main>', POSTS)).toThrow(/found 0/)
    const filled = prerenderBlogIndex(PAGE, POSTS)
    expect(() => prerenderBlogIndex(filled, POSTS)).toThrow(/found 0/)
  })
})
