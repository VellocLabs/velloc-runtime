/**
 * `shellPathReach` (F-13): the directories a Bash or PowerShell line enters or
 * walks, resolved against the directory the line is in at that point.
 */
import { describe, expect, it } from 'vitest'
import { shellPathReach, type ShellDialect } from '../permissions/shellPathReach'

const WIN = { cwd: 'D:\\work\\project', hostCwd: 'D:\\work\\project', homeDir: 'C:\\Users\\me' }
const POSIX = { cwd: '/home/me/project', hostCwd: '/home/me/project', homeDir: '/home/me' }

const reach = (command: string, dialect: ShellDialect = 'bash', base = WIN) =>
  shellPathReach(command, dialect, base).map(r => (r.foreign ? `foreign:${r.path}` : r.path))

describe('shellPathReach, Bash on Windows', () => {
  it.each([
    ['find . -name x', ['D:\\work\\project']],
    ['find -name x', ['D:\\work\\project']],
    ['find / -name x', ['foreign:/']],
    ['find /tmp', ['foreign:/tmp']],
    ['find /c -name x', ['C:\\']],
    ['find /d/work/project/src', ['D:\\work\\project\\src']],
    ['find /cygdrive/e/x', ['E:\\x']],
    ['find C:/ -name x', ['C:\\']],
    ['find "D:\\Program Files" -name x', ['D:\\Program Files']],
    ['find -L src ../other -name x', ['D:\\work\\project\\src', 'D:\\work\\other']],
    ['ls -la ..', ['D:\\work']],
    ['ls', ['D:\\work\\project']],
    ['du -sh ~/Downloads', ['C:\\Users\\me\\Downloads']],
    ['cd /d/other && find . -name x', ['D:\\other', 'D:\\other']],
    ['cd src; cd ..; cd ..; ls', ['D:\\work\\project\\src', 'D:\\work\\project', 'D:\\work', 'D:\\work']],
    ['echo $(find / -name x)', ['foreign:/']],
    ['ls\nfind /e', ['D:\\work\\project', 'E:\\']],
    ['sudo find /c', ['C:\\']],
    ['timeout 30 find /e', ['E:\\']],
    ['nice -n 5 find /e', ['E:\\']],
    ['env -i PATH=/bin find /e', ['E:\\']],
    ['xargs -n 1 ls /e', ['E:\\']],
    ['if find /e -name x; then echo y; fi', ['E:\\']],
    ['while ls /e; do sleep 1; done', ['E:\\']],
    ['ls 2>/dev/null /e', ['E:\\']],
    ['du -sh /e > sizes.txt', ['E:\\']],
    ['diff <(ls /e) x.txt', ['E:\\']],
    ['ls /e/logs/*.txt', ['E:\\logs']],
    ['ls //server/share', ['\\\\server\\share\\']],
    ['bash -c "cd /e && find ."', ['E:\\', 'E:\\']],
    ["pwsh -Command 'Get-ChildItem C:/'", ['C:\\']],
  ])('%j', (command, expected) => {
    expect(reach(command)).toEqual(expected)
  })

  it('reports a path known only at run time as null', () => {
    expect(reach('find "$HOME" -name x')).toEqual([null])
    expect(reach('cd $(git rev-parse --show-toplevel) && find .')).toEqual([null, null])
    expect(reach('cd - && ls')).toEqual([null, null])
    expect(reach('cd `pwd`/x && ls')).toEqual([null, null])
  })

  it('ignores the words of other commands, quoted text and heredoc bodies', () => {
    expect(reach('echo find /')).toEqual([])
    expect(reach('grep -r "cd /" .')).toEqual([])
    expect(reach('findstr /c:foo bar.txt')).toEqual([])
    expect(reach('git commit -m "note\nfind / is refused"')).toEqual([])
    expect(reach("cat > n.md <<'EOF'\nfind / -name x\ncd /c\nEOF")).toEqual([])
    expect(reach('npm test 2>&1 | tail -n 30')).toEqual([])
  })

  it('reads a comment as data, never as the start of a quote', () => {
    expect(reach("ls # don't look\nfind /e")).toEqual(['D:\\work\\project', 'E:\\'])
  })

  it('reads an arithmetic shift as no heredoc', () => {
    expect(reach('echo $((x<<2)); find /e')).toEqual(['E:\\'])
  })

  it('reports a substitution inside a nested shell line as unknown', () => {
    expect(reach('bash -c "find $(echo /) -name x"')).toEqual([null])
  })

  it('reads a climb after a wildcard as unknown', () => {
    expect(reach('ls src*/../..')).toEqual([null])
    expect(reach('find D:/work/project/*/../../..')).toEqual([null])
  })

  it('reads a substitution from every directory the line passes through', () => {
    expect(reach('echo $(find .. -name x) && cd src')).toEqual([
      'D:\\work\\project\\src',
      'D:\\work',
      'D:\\work\\project',
    ])
  })

  it('reads the whole cmd /c line with Windows paths and & between commands', () => {
    expect(reach('cmd /c dir E:\\\\')).toEqual(['E:\\'])
    expect(reach('cmd /c "dir E:\\data"')).toEqual(['E:\\data'])
    expect(reach('cmd /c "dir src & dir F:\\secret"')).toEqual(['D:\\work\\project\\src', 'F:\\secret'])
    expect(reach('cmd /c "dir %TEMP%"')).toEqual([null])
  })

  it('reads a Bash brace expansion as unknown', () => {
    expect(reach('ls {/,.}')).toEqual([null])
    expect(reach('ls {..,.}/../..')).toEqual([null])
  })

  it('bounds the directories a substitution is read from', () => {
    const line = 'echo $(ls) && cd a && cd b && cd c && cd d && cd e'
    expect(reach(line).filter(p => p === null).length).toBeGreaterThan(0)
  })

  it('stops reading find paths at the first expression word', () => {
    expect(reach('find . -path / -prune')).toEqual(['D:\\work\\project'])
  })
})

describe('shellPathReach, PowerShell on Windows', () => {
  it.each([
    ['Get-ChildItem -Recurse', ['D:\\work\\project']],
    ['Get-ChildItem C:\\ -Recurse -Filter *.log', ['C:\\']],
    ['gci -Path E:\\data', ['E:\\data']],
    ['Get-ChildItem -LiteralPath "D:\\a b"', ['D:\\a b']],
    ['dir \\', ['D:\\']],
    ['Set-Location ..\\..; Get-ChildItem', ['D:\\', 'D:\\']],
    ['cd src; ls', ['D:\\work\\project\\src', 'D:\\work\\project\\src']],
  ])('%j', (command, expected) => {
    expect(reach(command, 'powershell')).toEqual(expected)
  })

  it('reports a variable path as null and ignores other cmdlets', () => {
    expect(reach('Get-ChildItem $env:TEMP', 'powershell')).toEqual([null])
    expect(reach('Get-Content C:\\x.txt; Write-Output "cd C:\\"', 'powershell')).toEqual([])
  })
})

describe('shellPathReach, Bash on a POSIX host', () => {
  it('reads / as the filesystem root, not a foreign path', () => {
    expect(reach('find / -name x', 'bash', POSIX)).toEqual(['/'])
    expect(reach('cd ../other && ls', 'bash', POSIX)).toEqual(['/home/me/other', '/home/me/other'])
  })
})
