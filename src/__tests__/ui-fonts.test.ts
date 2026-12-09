import { describe, expect, it } from 'vitest'
import { normalizeHostFacts } from '../browser/bridge/hostFacts'
import { normalizeBrowserHostManifest } from '../browser/bridge/protocol/manifest'
import { applyUiFontFamily, applyUiLanguage, UI_SANS_FONT_PROPERTY } from '../browser/boot/uiFonts'

const CHROME_LIST = "system-ui, 'Segoe UI', 'Microsoft YaHei UI', sans-serif"

function styleTarget() {
  const set = new Map<string, string>()
  return { set, root: { style: { setProperty: (name: string, value: string) => void set.set(name, value) } } }
}

describe('UI font follows the host font list', () => {
  it('the manifest keeps the host font list as a host fact', () => {
    const manifest = normalizeBrowserHostManifest({
      hostKind: 'desktop',
      capabilities: [],
      hostEnvironment: { platform: 'win32', fontFamily: CHROME_LIST },
    })
    expect(manifest?.hostEnvironment?.fontFamily).toBe(CHROME_LIST)
  })

  it.each([
    'a; color: red',
    'x} body { display: none',
    '</style><script>',
    String.raw`a\3b b`,
    'a'.repeat(513),
  ])('refuses a font list that could leave the declaration: %s', (value) => {
    expect(normalizeHostFacts({ platform: 'win32', fontFamily: value })?.fontFamily).toBeUndefined()
  })

  it('applies the host list as the UI sans font', () => {
    const { set, root } = styleTarget()
    expect(applyUiFontFamily(root, { fontFamily: CHROME_LIST })).toBe(true)
    expect(set.get(UI_SANS_FONT_PROPERTY)).toBe(CHROME_LIST)
  })

  it('keeps the page fallback when the host sends no list', () => {
    const { set, root } = styleTarget()
    expect(applyUiFontFamily(root, undefined)).toBe(false)
    expect(applyUiFontFamily(root, { platform: 'win32' })).toBe(false)
    expect(set.size).toBe(0)
  })
})

describe('page lang follows the UI language', () => {
  it('the manifest keeps the UI language as a host fact', () => {
    const manifest = normalizeBrowserHostManifest({
      hostKind: 'desktop',
      capabilities: [],
      hostEnvironment: { platform: 'win32', uiLanguage: 'zh' },
    })
    expect(manifest?.hostEnvironment?.uiLanguage).toBe('zh')
  })

  it.each(['zh" onload="x', 'en-US', 'a', '<b>', 'x'.repeat(9)])('refuses a value that is not a language subtag: %s', (value) => {
    expect(normalizeHostFacts({ platform: 'win32', uiLanguage: value })?.uiLanguage).toBeUndefined()
  })

  it('sets the page lang to the UI language', () => {
    const root = { lang: 'en' }
    expect(applyUiLanguage(root, { uiLanguage: 'ja' })).toBe('ja')
    expect(root.lang).toBe('ja')
  })

  it('falls back to en without one', () => {
    const root = { lang: 'zh' }
    expect(applyUiLanguage(root, { platform: 'win32' })).toBe('en')
    expect(applyUiLanguage({ lang: '' }, undefined)).toBe('en')
  })
})
