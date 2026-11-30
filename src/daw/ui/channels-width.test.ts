import { describe, expect, it } from 'vitest'
import { channelsMax, clampChannelsWidth, restoreChannelsWidth } from './channels-width'

describe('channels width', () => {
  it('limits widths to the minimum and viewport maximum', () => {
    expect(channelsMax(1100)).toBe(440)
    expect(channelsMax(2000)).toBe(480)
    expect(clampChannelsWidth(1, 1200)).toBe(216)
    expect(clampChannelsWidth(900, 1100)).toBe(440)
    expect(clampChannelsWidth(320, 1100)).toBe(320)
  })

  it('restores valid values and falls back for invalid storage', () => {
    expect(restoreChannelsWidth('400', 1100)).toBe(400)
    expect(restoreChannelsWidth('480', 1100)).toBe(440)
    for (const value of [null, '', '  ', 'bad', 'Infinity']) {
      expect(restoreChannelsWidth(value, 1200)).toBe(216)
    }
  })
})
