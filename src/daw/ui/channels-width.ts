export const CHANNELS_DEFAULT = 216
export const CHANNELS_MIN = 216
export const CHANNELS_STORAGE_KEY = 'tracks.channelsWidth'

export function channelsMax(windowWidth: number): number {
  return Math.min(windowWidth * 0.4, 480)
}

export function clampChannelsWidth(width: number, windowWidth: number): number {
  return Math.max(CHANNELS_MIN, Math.min(channelsMax(windowWidth), width))
}

export function restoreChannelsWidth(stored: string | null, windowWidth: number): number {
  const width = stored === null || stored.trim() === '' ? NaN : Number(stored)
  return clampChannelsWidth(Number.isFinite(width) ? width : CHANNELS_DEFAULT, windowWidth)
}
