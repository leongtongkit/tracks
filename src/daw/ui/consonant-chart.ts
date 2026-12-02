import { t, tk } from '../../i18n/i18n'
import './consonant-chart.css'

export const PLACES = [tk('Bilabial'), tk('Labiodental'), tk('Dental'), tk('Alveolar'), tk('Postalveolar'), tk('Retroflex'), tk('Palatal'), tk('Velar'), tk('Uvular'), tk('Pharyngeal'), tk('Glottal')]
/** short headings for the chart's narrow columns (the full names are the cells' titles) */
export const PLACE_SHORT = [tk('Bilab'), tk('Labdent'), tk('Dental'), tk('Alveol'), tk('Postalv'), tk('Retrofl'), tk('Palatal'), tk('Velar'), tk('Uvular'), tk('Pharyn'), tk('Glottal')]
export const MANNERS: Record<string, string> = { 'Lateral fricative': tk('Lat fric'), Approximant: tk('Approx') }
/** the manners as the rows name them, marked for translation */
export const MANNER_NAMES: string[] = [tk('Plosive'), tk('Nasal'), tk('Trill'), tk('Tap'), tk('Fricative'), tk('Lateral fricative'), tk('Approximant'), tk('Lateral')]
export const CHART: [string, (string | null)[][]][] = [
  ["Plosive", [["p", "b"], [null, null], [null, null], ["t", "d"], [null, null], ["ʈ", "ɖ"], ["c", "ɟ"], ["k", "g"], ["q", "ɢ"], [null, null], ["ʔ", null]]],
  ["Nasal", [[null, "m"], [null, "ɱ"], [null, null], [null, "n"], [null, null], [null, "ɳ"], [null, "ɲ"], [null, "ŋ"], [null, "ɴ"], [null, null], [null, null]]],
  ["Trill", [[null, "ʙ"], [null, null], [null, null], [null, "r"], [null, null], [null, null], [null, null], [null, null], [null, "ʀ"], [null, null], [null, null]]],
  ["Tap", [[null, null], [null, null], [null, null], [null, "ɾ"], [null, null], [null, "ɽ"], [null, null], [null, null], [null, null], [null, null], [null, null]]],
  ["Fricative", [["ɸ", "β"], ["f", "v"], ["θ", "ð"], ["s", "z"], ["ʃ", "ʒ"], ["ʂ", "ʐ"], ["ç", "ʝ"], ["x", "ɣ"], ["χ", "ʁ"], ["ħ", "ʕ"], ["h", "ɦ"]]],
  ["Lateral fricative", [[null, null], [null, null], [null, null], ["ɬ", "ɮ"], [null, null], [null, null], [null, null], [null, null], [null, null], [null, null], [null, null]]],
  ["Approximant", [[null, null], [null, "ʋ"], [null, null], [null, "ɹ"], [null, null], [null, "ɻ"], [null, "j"], [null, "ɰ"], [null, null], [null, null], [null, null]]],
  ["Lateral", [[null, null], [null, null], [null, null], [null, "l"], [null, null], [null, "ɭ"], [null, "ʎ"], [null, null], [null, null], [null, null], [null, null]]],
];

export function buildConsonantChart(o: { onPad(c: string, vowel: string): void; sounding(): string | null }): HTMLElement {
  const section = document.createElement('section')
  section.className = 'consonant-section'
  const label = document.createElement('span')
  label.textContent = t('Between two vowels')
  const chooser = document.createElement('div')
  chooser.className = 'consonant-vowels'
  chooser.setAttribute('role', 'group')
  chooser.setAttribute('aria-label', t('Vowel around it'))
  let vowel = 'ɑ'
  const vowels: HTMLButtonElement[] = []
  for (const v of ['ɑ', 'i', 'u', 'ə']) {
    const button = document.createElement('button')
    button.type = 'button'; button.className = 'seg-btn'; button.dataset.track = 'voice.speech_pad_vowel'; button.textContent = v
    const select = (): void => { for (const b of vowels) { const on = b.textContent === vowel; b.classList.toggle('seg-on', on); b.setAttribute('aria-pressed', String(on)) } }
    button.addEventListener('pointerdown', e => e.preventDefault())
    button.addEventListener('click', () => { vowel = v; select() })
    vowels.push(button); chooser.append(button)
  }
  vowels[0].classList.add('seg-on'); vowels.forEach(b => b.setAttribute('aria-pressed', String(b === vowels[0])))
  const wrap = document.createElement('div')
  wrap.className = 'consonant-scroll'
  const table = document.createElement('table')
  table.className = 'consonant-chart'
  const thead = document.createElement('thead'), header = document.createElement('tr')
  header.append(document.createElement('th'))
  PLACES.forEach((place, i) => {
    const th = document.createElement('th')
    th.scope = 'col'; th.title = t(place); th.setAttribute('aria-label', t(place)); th.textContent = t(PLACE_SHORT[i])
    header.append(th)
  })
  thead.append(header); table.append(thead)
  const tbody = document.createElement('tbody')
  const pads: HTMLButtonElement[] = []
  for (const [manner, cells] of CHART) {
    const row = document.createElement('tr'), heading = document.createElement('th')
    heading.scope = 'row'; heading.title = t(manner); heading.setAttribute('aria-label', t(manner)); heading.textContent = t(MANNERS[manner] ?? manner)
    row.append(heading)
    for (const pair of cells) {
      const cell = document.createElement('td')
      for (const symbol of pair) {
        if (!symbol) { cell.append(document.createElement('span')); continue }
        const button = document.createElement('button')
        button.type = 'button'; button.className = 'consonant-pad'; button.dataset.ipa = symbol; button.dataset.track = 'voice.speech_pad'
        button.textContent = symbol; button.title = t('Say it between two vowels')
        button.addEventListener('pointerdown', e => e.preventDefault())
        button.addEventListener('click', () => o.onPad(symbol, vowel))
        pads.push(button); cell.append(button)
      }
      row.append(cell)
    }
    tbody.append(row)
  }
  table.append(tbody); wrap.append(table); section.append(label, chooser, wrap)
  const timer = setInterval(() => {
    if (!section.isConnected) { clearInterval(timer); return }
    const now = o.sounding()
    for (const pad of pads) pad.classList.toggle('now', pad.dataset.ipa === now)
  }, 60)
  return section
}
