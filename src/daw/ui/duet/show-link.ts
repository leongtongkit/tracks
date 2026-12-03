import { t } from '../../../i18n/i18n'

// A link that opens a show, /studio?show=<id>, as the site opens ?show=<id> (CHIMERA src/ui/App.tsx:31-35 and
// DuetPage.tsx at 9ce7771): the id names a folder under /shows/ holding show.json and the files it lists. They are
// fetched here into the same files the folder picker gives the importer. Loaded only when a link names a show.

/** The folder a link names, when it is a plain folder name (the site's own rule). */
export const linkedShowId = (raw: string): string | null => (/^[\w-]+$/.test(raw) ? raw : null)

class NoShow extends Error {}

/** show.json and every file it names, from /shows/<id>/. */
export async function fetchShowFiles(id: string, get: (url: string) => Promise<Response> = url => fetch(url)): Promise<File[]> {
  const file = async (name: string): Promise<File> => {
    if (!/^\w[\w.-]*$/.test(name)) throw new Error(`${name} is not a file in the show's folder`)
    const res = await get(`/shows/${id}/${name}`)
    if (!res.ok) throw name === 'show.json' && res.status === 404 ? new NoShow() : new Error(`${name}: ${res.status}`)
    return new File([await res.arrayBuffer()], name)
  }
  const showFile = await file('show.json')
  let show: { audio?: unknown; voices?: unknown }
  try { show = JSON.parse(await showFile.text()) } catch { throw new Error('show.json is not JSON') }
  const voices = Array.isArray(show.voices) ? (show.voices as ({ tele?: unknown; melody?: unknown } | null)[]) : []
  const names = [show.audio, ...voices.flatMap(v => [v?.tele, v?.melody])].filter((n): n is string => typeof n === 'string' && n !== '')
  return [showFile, ...(await Promise.all([...new Set(names)].map(file)))]
}

/** Open the linked show with `open` (the Songs panel's own show import, which asks before replacing a song in
 *  progress), or say plainly why not; the studio stays as it was. */
export async function openShowLink(raw: string, open: (files: File[]) => Promise<void>, say: (text: string) => void, get?: (url: string) => Promise<Response>): Promise<void> {
  const id = linkedShowId(raw), name = raw.slice(0, 60)
  try {
    if (!id) throw new NoShow()
    await open(await fetchShowFiles(id, get))
  } catch (e) {
    console.warn('show link:', e)
    say(e instanceof NoShow ? t('There is no show called “{name}”.', { name }) : t('The show “{name}” could not open: a file in it is missing or unreadable.', { name }))
  }
}
