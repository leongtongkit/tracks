import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// The cleaner (cleanup.ts, its guard, the worker and the model) stays out of the studio's first load:
// the app imports only cleanup-state.ts statically, and cleanup.ts loads on the first press.
const sources = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return sources(path)
  return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : []
})

it('nothing outside the cleaner imports it statically', () => {
  const cleaner = /voice[\\/]cleanup(-worker)?\.ts$/
  const staticImport = /^import (?!type )[^\n]*from '[^']*\/cleanup(-guard)?'/m
  const offenders = sources('src').filter(f => !cleaner.test(f) && staticImport.test(readFileSync(f, 'utf8')))
  expect(offenders).toEqual([])
})

it('the check would catch a static import', () => {
  const staticImport = /^import (?!type )[^\n]*from '[^']*\/cleanup(-guard)?'/m
  expect(staticImport.test("import { setVoiceCleanup } from '../voice/cleanup'\n")).toBe(true)
  expect(staticImport.test("import { voiceCleanupOn } from '../voice/cleanup-state'\n")).toBe(false)
  expect(staticImport.test("import type { CleanupRequest } from './cleanup'\n")).toBe(false)
})
