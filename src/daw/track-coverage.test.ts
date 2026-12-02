// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { readdirSync, readFileSync } from 'node:fs'
// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { scanTrackCoverage } from './track-coverage'

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry: { name: string; isDirectory(): boolean }) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : path.endsWith('.ts') && !/\.(test|d)\.ts$/.test(path) ? [path] : []
  })
}

test('scanner finds missing and invalid ids and accepts exemptions', () => {
  const source = `const a = document.createElement('button')
a.dataset.track = 'toolbar.save'
const b = document.createElement('button')
// track: none (hidden input)
const c = document.createElement('input')
const d = document.createElement('button')
d.dataset.track = 'Toolbar.Bad'`
  expect(scanTrackCoverage(source)).toEqual([{ line: 3, kind: 'untagged' }, { line: 7, kind: 'invalid' }])
})

test('interactive controls have tracking ids', () => {
  const paths = ['src/daw', 'src/ui', 'src/sheet', 'src/feedback', 'src/player', 'src/record'].flatMap(files).concat(['src/mobile-gate.ts', 'studio.html', 'sheet-music.html'])
  const issues = paths.flatMap(path => scanTrackCoverage(readFileSync(path, 'utf8'), path.endsWith('.html')).map(issue => ({ path, ...issue })))
  const counts: Record<string, number> = {}
  for (const issue of issues) {
    if (issue.kind === 'untagged') counts[issue.path] = (counts[issue.path] ?? 0) + 1
    console.log(`${issue.path}:${issue.line} ${issue.kind}`)
  }
  console.log('Untagged counts:', JSON.stringify(counts))
  expect(issues).toEqual([])
})
