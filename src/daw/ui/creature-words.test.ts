// Vitest runs this file in Node; the application TypeScript config omits Node types.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
// @ts-ignore Node types are installed only by some dependencies.
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { creatureCatalog, loadEngine } from '../voice/engine'
import { CREATURE_IDS } from '../voice/creature-format'
import { CREATURE_WORDS } from './creature-words'

// Every English word the creature panel takes from the engine's catalog is marked for translation.
describe('the creature catalog words', () => {
  it('lists every name, hint, label, unit, latin name, blurb and role the panel shows', async () => {
    await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
    const shown = new Set<string>()
    for (const c of creatureCatalog().filter(x => (CREATURE_IDS as readonly string[]).includes(x.id))) {
      for (const w of [c.latin, c.blurb, c.role]) if (w) shown.add(w)
      for (const p of c.params) { shown.add(p.label); if (p.unit) shown.add(p.unit) }
      for (const k of c.calls) { shown.add(k.name); shown.add(k.hint) }
    }
    expect(shown.size).toBeGreaterThan(60)
    expect([...shown].filter(w => !CREATURE_WORDS.includes(w)), 'catalog words not in creature-words.ts').toEqual([])
  })
})
