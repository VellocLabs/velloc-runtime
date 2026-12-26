import { describe, expect, it } from 'vitest'
import { APT_INDEX_URLS, isNewer, newestInIndex, parseInstalledPackage } from '../../appUpdate/aptPackage'

const entry = (version: string) =>
  `Package: velloc\nVersion: ${version}\nDepends: libc6 (>= 2.31)\nFilename: velloc_${version}_amd64.deb\nDescription: one\n two`

describe('the installed package', () => {
  it('is a channel and a version, and nothing else is taken for one', () => {
    expect(parseInstalledPackage('beta 1.155.3.72\n')).toEqual({ channel: 'beta', version: '1.155.3.72' })
    expect(parseInstalledPackage('stable 1.155.3.72')).toEqual({ channel: 'stable', version: '1.155.3.72' })
    for (const text of ['', 'beta', 'nightly 1.155.3.72', 'beta 1.155.3', 'beta 1.155.3.72 x', 'beta 1.155.3.72\nbeta 1.155.3.73']) {
      expect(parseInstalledPackage(text)).toBeNull()
    }
  })
})

describe('the apt index', () => {
  it('has one address per channel', () => {
    expect(APT_INDEX_URLS).toEqual({
      stable: 'https://velloc.app/apt/stable/Packages',
      beta: 'https://velloc.app/apt/beta/Packages',
    })
  })

  it('gives its highest version, by number, whatever the order', () => {
    expect(newestInIndex([entry('1.155.3.9~beta'), entry('1.155.3.10~beta')].join('\n\n'))).toBe('1.155.3.10')
    expect(newestInIndex([entry('1.155.3.10'), entry('1.155.3.9')].join('\n\n'))).toBe('1.155.3.10')
  })

  it('gives only four dotted integers', () => {
    for (const text of ['', '<html>404</html>', entry('1.155.3'), entry('1.155.3.72 <b>'), ' Version: 1.155.3.72', entry('1.155.3.99999999')]) {
      expect(newestInIndex(text)).toBeNull()
    }
  })

  it('compares versions and nothing else', () => {
    expect(isNewer('1.155.3.10', '1.155.3.9')).toBe(true)
    expect(isNewer('1.155.3.9', '1.155.3.9')).toBe(false)
    expect(isNewer('1.155.3.10', 'dev')).toBe(false)
  })
})
