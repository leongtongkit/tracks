import { t } from '../../i18n/i18n'
import type { CreatureId } from '../voice/creature-format'

/** A creature's name in the page's language (the clip label and the panel; the engine's catalog names are English). */
export function creatureName(id: CreatureId): string {
  switch (id) {
    case 'songbird': return t('Songbird')
    case 'seal': return t('Seal')
    case 'alligator': return t('Alligator')
    case 'elephant': return t('Elephant')
  }
}
