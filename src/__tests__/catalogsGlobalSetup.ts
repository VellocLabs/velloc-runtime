import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestProject } from 'vitest/node'
import { en } from '../browser/webview/i18n/messages/en'
import { zh } from '../browser/webview/i18n/messages/zh'
import { es } from '../browser/webview/i18n/messages/es'
import { fr } from '../browser/webview/i18n/messages/fr'
import { de } from '../browser/webview/i18n/messages/de'
import { ja } from '../browser/webview/i18n/messages/ja'
import { ko } from '../browser/webview/i18n/messages/ko'

declare module 'vitest' {
  export interface ProvidedContext {
    /**
     * Directory holding `<locale>.json` for every shipped catalog; empty in
     * watch mode, where setup.ts imports the catalog modules instead.
     */
    testCatalogDir: string
  }
}

const CATALOGS = { en, zh, es, fr, de, ja, ko }

/**
 * Writes every catalog to JSON once per run; setup.ts reads a locale on its
 * first lookup. Watch mode gets no snapshot, because a catalog edit must
 * reach the next re-run.
 */
export default function setup(project: TestProject): (() => void) | undefined {
  if (project.config.watch) {
    project.provide('testCatalogDir', '')
    return undefined
  }
  const hash = createHash('sha256')
  for (const [locale, messages] of Object.entries(CATALOGS)) {
    hash.update(locale).update(JSON.stringify(messages))
  }
  const dir = path.join(tmpdir(), `nexus-test-catalogs-${hash.digest('hex').slice(0, 16)}`)
  mkdirSync(dir, { recursive: true })
  for (const [locale, messages] of Object.entries(CATALOGS)) {
    writeFileSync(path.join(dir, `${locale}.json`), JSON.stringify(messages))
  }
  project.provide('testCatalogDir', dir)
  return () => rmSync(dir, { recursive: true, force: true })
}
