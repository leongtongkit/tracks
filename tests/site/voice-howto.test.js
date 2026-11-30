import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('explains how to make Tracks sing', () => {
  const help = readFileSync('public/help/index.html', 'utf8')
  expect(help).toContain('Make Tracks sing')
  expect(help).toContain('Make notes from my words')
})
