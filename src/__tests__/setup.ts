import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, inject } from 'vitest'
import { clearConversationStore } from '../sessions/sessionStore'
import { resetProcessFs } from '../utils/fs/runtimeFs'
import { getRoutineSchedulerSingleton } from '../routines/runtimeSingletons'
import { en, type Messages } from '../browser/webview/i18n/messages/en'
import { LOCALES, setCatalog, type Locale } from '../browser/webview/i18n/translate'
import { modelMasking } from '../models/masking/maskingHolder'

// Catalogs are fetched at runtime, but tests call `createTranslate(locale)`
// synchronously and assert real translated text, so every locale is installed
// up front. With a catalog directory (catalogsGlobalSetup.ts), each locale
// reads its JSON on first lookup only; without one (watch mode, or a config
// without that global setup), the catalog modules are imported here.
const catalogDir = inject('testCatalogDir')

function lazyCatalog(dir: string, locale: Locale): Messages {
  let messages: Messages | undefined
  const load = (): Messages => {
    messages ??= JSON.parse(
      readFileSync(path.join(dir, `${locale}.json`), 'utf8'),
    ) as Messages
    return messages
  }
  return new Proxy({} as Messages, {
    get: (_target, key) => Reflect.get(load(), key),
    has: (_target, key) => Reflect.has(en, key) && Reflect.has(load(), key),
    ownKeys: () => Reflect.ownKeys(load()),
    getOwnPropertyDescriptor: (_target, key) =>
      Reflect.getOwnPropertyDescriptor(load(), key),
  })
}

async function importCatalog(locale: Locale): Promise<Messages> {
  const loaders: Record<Locale, () => Promise<Messages>> = {
    en: async () => (await import('../browser/webview/i18n/messages/en')).en,
    zh: async () => (await import('../browser/webview/i18n/messages/zh')).zh,
    es: async () => (await import('../browser/webview/i18n/messages/es')).es,
    fr: async () => (await import('../browser/webview/i18n/messages/fr')).fr,
    de: async () => (await import('../browser/webview/i18n/messages/de')).de,
    ja: async () => (await import('../browser/webview/i18n/messages/ja')).ja,
    ko: async () => (await import('../browser/webview/i18n/messages/ko')).ko,
  }
  return loaders[locale]()
}

for (const locale of LOCALES) {
  setCatalog(
    locale,
    catalogDir ? lazyCatalog(catalogDir, locale) : await importCatalog(locale),
  )
}

if (typeof globalThis.atob !== 'function') {
  globalThis.atob = (value: string) =>
    Buffer.from(value, 'base64').toString('binary')
}

if (typeof globalThis.btoa !== 'function') {
  globalThis.btoa = (value: string) =>
    Buffer.from(value, 'binary').toString('base64')
}

// The routine runtime's 30s RoutineScheduler interval has no teardown; stop it around every test so it cannot leak
// across files (`beforeEach` also catches one started by an unawaited `bootRoutineRuntimeOnce()`).
function stopLeakedRoutineScheduler(): void {
  getRoutineSchedulerSingleton()?.stop()
}

beforeEach(stopLeakedRoutineScheduler)

// Model masking starts `unknown` (requests refused) until settings are read;
// a test realm reads none, so it starts off. Masking tests reset it themselves.
beforeEach(() => {
  modelMasking.resetForTest()
  modelMasking.configure(undefined)
})

afterEach(() => {
  stopLeakedRoutineScheduler()
  clearConversationStore()
  resetProcessFs()
})
