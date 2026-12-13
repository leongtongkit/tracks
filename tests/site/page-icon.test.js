// A page with no icon link makes the browser ask for /favicon.ico, which the
// site does not serve: a blank tab icon and a 404 in the console. Every served
// page (the app pages at the top level and everything under public/) names the
// SVG icon instead.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { describe, it, expect } from 'vitest'

const root = (p) => fileURLToPath(new URL('../../' + p, import.meta.url))
const ICON = '<link rel="icon" type="image/svg+xml" href="/favicon.svg"'

const pages = readdirSync(root('.')).filter((name) => name.endsWith('.html')).map((name) => root(name))
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (name.endsWith('.html')) pages.push(p)
  }
}
walk(root('public'))

describe('every page names the site icon', () => {
  it('finds the app pages and the public pages', () => {
    expect(pages.map((p) => relative(root('.'), p))).toEqual(expect.arrayContaining(['live.html', 'embed.html', 'studio.html', 'index.html']))
    expect(pages.length).toBeGreaterThan(30)
  })

  it.each(pages.map((p) => relative(root('.'), p)))('%s links /favicon.svg', (rel) => {
    expect(readFileSync(root(rel), 'utf8')).toContain(ICON)
  })
})
