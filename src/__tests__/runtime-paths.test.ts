import { describe, expect, it } from 'vitest'
import {
  basenameRuntimePath,
  dirnameRuntimePath,
  driveRootedPath,
  extnameRuntimePath,
  isAbsoluteRuntimePath,
  joinRuntimePath,
  pathCompareKey,
  relativeRuntimePath,
  resolveRuntimePath,
} from '../utils/runtimePaths'

describe('runtimePaths', () => {
  it('normalizes and resolves posix paths', () => {
    expect(isAbsoluteRuntimePath('/workspace/demo')).toBe(true)
    expect(resolveRuntimePath('/workspace/demo', '../skills/./SKILL.md')).toBe(
      '/workspace/skills/SKILL.md',
    )
    expect(joinRuntimePath('/workspace/demo', '.velloc', 'skills')).toBe(
      '/workspace/demo/.velloc/skills',
    )
    expect(dirnameRuntimePath('/workspace/demo/.velloc/skills/SKILL.md')).toBe(
      '/workspace/demo/.velloc/skills',
    )
    expect(basenameRuntimePath('/workspace/demo/.velloc/skills/SKILL.md')).toBe(
      'SKILL.md',
    )
    expect(extnameRuntimePath('/workspace/demo/.velloc/skills/SKILL.md')).toBe(
      '.md',
    )
    expect(
      relativeRuntimePath(
        '/workspace/demo',
        '/workspace/demo/.velloc/skills/SKILL.md',
      ),
    ).toBe('.velloc/skills/SKILL.md')
  })

  it('normalizes and resolves windows paths', () => {
    expect(isAbsoluteRuntimePath('C:\\workspace\\demo')).toBe(true)
    expect(
      resolveRuntimePath('C:\\workspace\\demo', '..\\skills\\.\\SKILL.md'),
    ).toBe('C:\\workspace\\skills\\SKILL.md')
    expect(
      joinRuntimePath('C:\\workspace\\demo', '.velloc', 'skills'),
    ).toBe('C:\\workspace\\demo\\.velloc\\skills')
    expect(
      dirnameRuntimePath('C:\\workspace\\demo\\.velloc\\skills\\SKILL.md'),
    ).toBe('C:\\workspace\\demo\\.velloc\\skills')
    expect(
      basenameRuntimePath('C:\\workspace\\demo\\.velloc\\skills\\SKILL.md'),
    ).toBe('SKILL.md')
    expect(
      extnameRuntimePath('C:\\workspace\\demo\\.velloc\\skills\\SKILL.md'),
    ).toBe('.md')
    expect(
      relativeRuntimePath(
        'C:\\workspace\\demo',
        'C:\\workspace\\demo\\.velloc\\skills\\SKILL.md',
      ),
    ).toBe('.velloc\\skills\\SKILL.md')
  })

  it('reads a rooted path without a drive as its drive path on a drive-letter host', () => {
    expect(driveRootedPath('D:\\proj', '/d/proj/a.txt')).toBe('D:/proj/a.txt')
    expect(driveRootedPath('d:\\proj', '/d/proj/a.txt')).toBe('d:/proj/a.txt')
    expect(driveRootedPath('D:\\proj', '\\c\\tools')).toBe('C:/tools')
    expect(driveRootedPath('D:\\proj', '/e')).toBe('E:/')
    expect(driveRootedPath('D:\\proj', '/e/')).toBe('E:/')
  })

  it('treats a host whose folder is a network path as a drive-letter host', () => {
    expect(driveRootedPath('\\\\nas\\work\\proj', '/d/out/a.txt')).toBe('D:/out/a.txt')
    expect(driveRootedPath('\\\\nas\\work\\proj', '/tmp/a.txt')).toBeNull()
    expect(driveRootedPath('\\\\nas\\work\\proj', '\\\\nas\\work\\b')).toBe('\\\\nas\\work\\b')
  })

  it('has no drive path for a rooted path whose first segment is not a drive', () => {
    expect(driveRootedPath('D:\\proj', '/tmp/a.txt')).toBeNull()
    expect(driveRootedPath('D:\\proj', '/')).toBeNull()
    expect(driveRootedPath('D:\\proj', '\\Users\\me')).toBeNull()
  })

  it('leaves drive, network and relative paths, and every path on a host without drives', () => {
    for (const value of ['C:\\a\\b', 'C:/a/b', '\\\\server\\share\\a', '//server/share/a', 'a/b', 'd/proj']) {
      expect(driveRootedPath('D:\\proj', value)).toBe(value)
    }
    expect(driveRootedPath('/home/me', '/d/proj/a.txt')).toBe('/d/proj/a.txt')
    expect(driveRootedPath('/home/me', '/tmp/a.txt')).toBe('/tmp/a.txt')
  })

  it('returns the destination path when roots differ', () => {
    expect(
      relativeRuntimePath('/workspace/demo', 'C:\\workspace\\demo\\file.txt'),
    ).toBe('C:\\workspace\\demo\\file.txt')
  })
})

describe('pathCompareKey', () => {
  it('makes spellings of one path compare equal: separators, trailing slash, drive-letter case', () => {
    expect(pathCompareKey('D:\\repo\\pkg\\')).toBe(pathCompareKey('d:/repo/pkg'))
    expect(pathCompareKey('/home/u/p/')).toBe('/home/u/p')
    expect(pathCompareKey('/home/u/p//')).toBe('/home/u/p')
  })

  it('keeps a lone root, and the case of everything past the drive letter', () => {
    expect(pathCompareKey('/')).toBe('/')
    expect(pathCompareKey('C:\\Users\\Me')).toBe('c:/Users/Me')
    expect(pathCompareKey('/Home/U')).not.toBe(pathCompareKey('/home/u'))
  })
})
