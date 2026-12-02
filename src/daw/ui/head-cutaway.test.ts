import { describe, expect, it } from 'vitest'
import { HEAD, dragArtic, TractMap, type Handle } from './head-geometry'
import { freeTip, mergeArtic, pickHandle, screenToBody } from './head-cutaway'
import { NEUTRAL_ARTIC } from '../voice/voice-state'

describe('head interaction', () => {
  it('maps the corners of the screen to body coordinates', () => {
    const rect = { left: 20, top: 30, width: 393, height: 561 }
    expect(screenToBody(20, 30, rect)).toEqual({ x: HEAD.x0, y: HEAD.y1 })
    expect(screenToBody(413, 591, rect).x).toBeCloseTo(HEAD.x1)
    expect(screenToBody(413, 591, rect).y).toBeCloseTo(HEAD.y0)
  })
  it('picks the nearest handle within 22 pixels', () => {
    const handles: Handle[] = [{ id: 'jaw', pos: { x: 0, y: 0 }, label: '' }, { id: 'tip', pos: { x: 1, y: 0 }, label: '' }]
    expect(pickHandle(handles, { x: 0.8, y: 0 }, 10)).toBe('tip')
    expect(pickHandle(handles, { x: 4, y: 0 }, 10)).toBeNull()
  })
  it('merges the drag patch into existing play controls', () => {
    const tract = new TractMap({ scale: 1, pharynx: 1 } as ConstructorParameters<typeof TractMap>[0])
    const patch = dragArtic('jaw', { x: 0, y: 0 }, { x: 0, y: -0.3 }, { ...NEUTRAL_ARTIC }, false, tract)
    const play = mergeArtic({ source: { f0: 120 }, artic: { lipAp: 0.4 } }, patch)
    expect(play.artic?.jaw).toBeCloseTo(0.9)
    expect(play.artic?.lipAp).toBe(0.4)
    expect(play.source?.f0).toBe(120)
  })
  it('frees only the tip coordinates', () => {
    expect(freeTip({ source: { f0: 120 }, artic: { ttX: 5, ttY: 7, jaw: 1 } })).toEqual({ source: { f0: 120 }, artic: { jaw: 1 } })
  })
})
