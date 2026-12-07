// Writes the blog hub's post cards into the built dist/blog/index.html, so the
// page serves real links to every guide without JavaScript (crawlers included).
//
// The cards are the exact markup public/blog/blog.js renders from posts.json,
// so when blog.js later replaces #post-grid's innerHTML, nothing on screen
// changes. tests/site/blog-hub.test.js holds the two renderers to that.
//
// posts.json is written by an unattended routine in a public repo: every field
// is untrusted and is escaped exactly as blog.js escapes it.
//
// usage (after vite build): node scripts/prerender-blog-index.mjs [distDir]

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// p.date is a UTC calendar date (YYYY-MM-DD), formatted in UTC as blog.js does.
function fmtDate(d) {
  const t = Date.parse(String(d == null ? '' : d) + 'T00:00:00Z')
  if (isNaN(t)) return ''
  return new Date(t).toLocaleDateString('en-US', {
    timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric',
  })
}

/** The #post-grid innerHTML blog.js would write for these posts (newest first). */
export function renderPostGrid(posts) {
  const list = Array.isArray(posts) ? posts.slice() : []
  list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
  return list.map((p) => {
    const tags = (Array.isArray(p.tags) ? p.tags : []).map(esc).join(' · ')
    const href = '/blog/' + encodeURIComponent(String(p.slug == null ? '' : p.slug))
    const meta = [fmtDate(p.date), esc(p.readingTime)].filter(Boolean).join(' · ')
    return (
      '<a class="post-card" href="' + esc(href) + '">' +
        '<div class="pc-tags">' + tags + '</div>' +
        '<h2>' + esc(p.title) + '</h2>' +
        '<p class="pc-dek">' + esc(p.dek) + '</p>' +
        '<div class="pc-meta">' + meta + '</div>' +
      '</a>'
    )
  }).join('')
}

const EMPTY_GRID = /(<div id="post-grid"[^>]*>)(<\/div>)/g

/** The hub page with its empty #post-grid filled. Throws unless there is exactly one. */
export function prerenderBlogIndex(html, posts) {
  const found = html.match(EMPTY_GRID) || []
  if (found.length !== 1) {
    throw new Error(`expected one empty <div id="post-grid"> in blog/index.html, found ${found.length}`)
  }
  const cards = renderPostGrid(posts)
  return html.replace(EMPTY_GRID, (_, open, close) => open + cards + close)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dist = process.argv[2] || 'dist'
  const page = join(dist, 'blog', 'index.html')
  const posts = JSON.parse(readFileSync(join(dist, 'blog', 'posts.json'), 'utf8'))
  writeFileSync(page, prerenderBlogIndex(readFileSync(page, 'utf8'), posts))
  console.log(`prerender-blog-index: ${Array.isArray(posts) ? posts.length : 0} guide cards written into ${page}`)
}
