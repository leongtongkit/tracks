import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// The page scanner (scan.ts, its worker, the reader and the model) stays out of the editor's first
// load: the editor loads scan.ts with a dynamic import on the first press of Scan a page.
const sources = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return sources(path)
  return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : []
})

const staticImport = /^import (?!type )[^\n]*from '[^']*\/scan\/(scan|scan-worker|read|detect|staves)'/m
const staticImportInside = /^import (?!type )[^\n]*from '\.\/(scan|scan-worker|read|detect|staves)'/m

it('nothing outside the scanner imports it statically', () => {
  const inside = /sheet[\\/]scan[\\/]/
  const offenders = sources('src').filter(f => !inside.test(f) && staticImport.test(readFileSync(f, 'utf8')))
  expect(offenders).toEqual([])
})

it('the editor loads the scanner only with a dynamic import', () => {
  const main = readFileSync('src/sheet/main.ts', 'utf8')
  expect(main).toMatch(/await import\('\.\/scan\/scan'\)/)
  expect(staticImport.test(main)).toBe(false)
})

it('the check would catch a static import', () => {
  expect(staticImport.test("import { scanPhoto } from './scan/scan'\n")).toBe(true)
  expect(staticImport.test("import { scanPhoto } from '../sheet/scan/scan-worker'\n")).toBe(true)
  expect(staticImport.test("import type { ScanResult } from './scan/types'\n")).toBe(false)
  expect(staticImport.test("const { scanPhoto } = await import('./scan/scan')\n")).toBe(false)
  expect(staticImportInside.test("import { readStaff } from './read'\n")).toBe(true)
})
