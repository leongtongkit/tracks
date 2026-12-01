// Chinese lyrics need the Mandarin word list; it is fetched only when the words contain Chinese
// characters, once, and a failure is reported rather than singing nothing.

import type { Syllable } from '../../vendor/chimera/types'
import type { VoiceLang } from '../project'

const HAN = /[㐀-䶿一-鿿豈-﫿]/u
export const MANDARIN_ERROR = 'Chinese words could not be loaded'

export function needsMandarin(texts: readonly string[]): boolean {
  return texts.some(text => HAN.test(text))
}

/**
 * Answers a syllable request. `fetchList` gives the unzipped word list (or null); `give` hands it to
 * the engine. The list is loaded once, only when some text has Chinese characters; a failed load is
 * tried again by the next request.
 */
export function syllableReader(
  fetchList: () => Promise<string | null>,
  give: (text: string) => void,
  read: (text: string, lang?: VoiceLang) => Syllable[],
): (texts: string[], lang?: VoiceLang) => Promise<Syllable[][]> {
  let loaded: Promise<void> | null = null
  const load = (): Promise<void> => loaded ??= (async () => {
    const text = await fetchList().catch(() => null)
    if (!text) throw new Error(MANDARIN_ERROR)
    try { give(text) } catch { throw new Error(MANDARIN_ERROR) }
  })().catch(e => { loaded = null; throw e })
  return async (texts, lang) => {
    if (needsMandarin(texts)) await load()
    return texts.map(text => read(text, lang))
  }
}
