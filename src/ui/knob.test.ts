import { describe, expect, it } from 'vitest'
import { isControlId } from '../daw/analytics'
import { CONTINUOUS } from '../params/registry'
import { pathToTrackId } from './knob'

describe('parameter tracking ids', () => {
  it('converts every continuous parameter path into a valid id', () => {
    for (const param of CONTINUOUS) expect(isControlId(pathToTrackId(param.path)), param.path).toBe(true)
    expect(pathToTrackId('osc.1.unison.detune')).toBe('instrument.osc_1_unison_detune')
    expect(pathToTrackId('Filter.Cutoff-Hz')).toBe('instrument.filter_cutoff_hz')
    expect(isControlId(pathToTrackId('x'.repeat(100)))).toBe(true)
  })
})
