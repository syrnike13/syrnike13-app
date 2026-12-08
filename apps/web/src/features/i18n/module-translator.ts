import { createTranslator, type Translator } from '@syrnike13/ui/i18n'

import en from '#/messages/en.json'
import ru from '#/messages/ru.json'

import { detectLocale } from './locale-store'

const CATALOGS = { en, ru }

/**
 * Translator for modules that cannot call hooks (effects, stores) but still
 * show user-facing text such as error toasts. React components keep using
 * `useTranslations`; this reads the same catalogs and the stored locale.
 */
export function appTranslator(namespace: string): Translator {
  const locale = detectLocale()
  return createTranslator(CATALOGS[locale], locale, namespace)
}
