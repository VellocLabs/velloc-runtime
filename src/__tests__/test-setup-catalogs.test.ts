import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { en, type MessageKey } from '../browser/webview/i18n/messages/en'
import { zh } from '../browser/webview/i18n/messages/zh'
import { es } from '../browser/webview/i18n/messages/es'
import { fr } from '../browser/webview/i18n/messages/fr'
import { de } from '../browser/webview/i18n/messages/de'
import { ja } from '../browser/webview/i18n/messages/ja'
import { ko } from '../browser/webview/i18n/messages/ko'
import {
  LOCALES,
  createTranslate,
  interpolate,
  isCatalogLoaded,
  isMessageKey,
} from '../browser/webview/i18n/translate'

const SOURCES = { en, zh, es, fr, de, ja, ko }

describe('catalogs installed by the test setup', () => {
  it('installs every locale before the first test', () => {
    for (const locale of LOCALES) expect(isCatalogLoaded(locale)).toBe(true)
  })

  it('serves every key of every locale as its catalog module holds it', () => {
    for (const locale of LOCALES) {
      const t = createTranslate(locale)
      const source = SOURCES[locale] as Partial<Record<MessageKey, string>>
      for (const key of Object.keys(en) as MessageKey[]) {
        expect(t(key), `${locale} ${key}`).toBe(
          interpolate(source[key] ?? en[key], undefined),
        )
      }
    }
  })

  it('keeps the catalog modules out of the static imports of setup.ts', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./setup.ts', import.meta.url)),
      'utf8',
    )
    const valueImports = [
      ...source.matchAll(/^import\s+(?!type\b)[\s\S]*?from\s+['"]([^'"]+)['"]/gm),
    ].map((m) => m[1])
    expect(valueImports).toContain('../browser/webview/i18n/translate')
    expect(valueImports.filter((s) => s.includes('i18n/messages/'))).toEqual([])
  })

  it('knows the catalog keys and nothing else', () => {
    expect(isMessageKey('slash.out.compactNoMessages')).toBe(true)
    expect(isMessageKey('no.such.key.anywhere')).toBe(false)
  })
})
