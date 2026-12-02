/**
 * `readShellLine` (F-13): the paths a Bash or PowerShell line reads, creates or
 * changes, resolved against the directory the line is in at that point.
 */
import { describe, expect, it } from 'vitest'
import { readShellLine, type ShellDialect } from '../permissions/shellPathReach'

const WIN = { cwd: 'D:\\work\\project', hostCwd: 'D:\\work\\project', homeDir: 'C:\\Users\\me' }
const POSIX = { cwd: '/home/me/project', hostCwd: '/home/me/project', homeDir: '/home/me' }

const read = (command: string, dialect: ShellDialect = 'bash', base = WIN) => readShellLine(command, dialect, base)
const reach = (command: string, dialect: ShellDialect = 'bash', base = WIN) =>
  read(command, dialect, base).reach.map(r => (r.foreign ? `foreign:${r.path}` : r.path))
const ops = (command: string, dialect: ShellDialect = 'bash') =>
  read(command, dialect).reach.map(r => `${r.op}:${r.path}`)

describe('readShellLine, Bash on Windows', () => {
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
    ['env -i PATH=/bin find /e', ['E:\\']],
    ['xargs -n 1 ls /e', ['E:\\']],
    ['if find /e -name x; then echo y; fi', ['E:\\']],
    ['ls 2>/dev/null /e', ['E:\\']],
    ['ls /e/logs/*.txt', ['E:\\logs']],
    ['cat E:/notes/a.txt', ['E:\\notes\\a.txt']],
    ['head -n 5 ../x.log', ['D:\\work\\x.log']],
    ['grep -rn needle E:/src', ['E:\\src']],
    ['grep needle notes.txt', ['D:\\work\\project\\notes.txt']],
    ['rg needle', ['D:\\work\\project']],
    ['awk "{print}" /e/a.csv', ['E:\\a.csv']],
    ['jq .name /e/a.json', ['E:\\a.json']],
    ['git -C /e/repo status', ['E:\\repo']],
    ['sha256sum /e/a.bin', ['E:\\a.bin']],
    ['cat x.txt > /dev/null', ['D:\\work\\project\\x.txt']],
  ])('%j', (command, expected) => {
    expect(reach(command)).toEqual(expected)
  })

  it('tells reads from creates and changes', () => {
    expect(ops('mkdir -p E:/new && touch E:/new/a')).toEqual(['create:E:\\new', 'create:E:\\new\\a'])
    expect(ops('rm -rf build')).toEqual(['change:D:\\work\\project\\build'])
    expect(ops('cp a.txt E:/b.txt')).toEqual(['read:D:\\work\\project\\a.txt', 'change:E:\\b.txt'])
    expect(ops('mv a.txt E:/b.txt')).toEqual(['change:D:\\work\\project\\a.txt', 'change:E:\\b.txt'])
    expect(ops('echo x | tee E:/log.txt')).toEqual(['change:E:\\log.txt'])
    expect(ops('sed -i s/a/b/ E:/a.txt')).toEqual(['change:E:\\a.txt'])
    expect(ops('sed s/a/b/ E:/a.txt')).toEqual(['read:E:\\a.txt'])
  })

  it('reports a path known only at run time as null', () => {
    expect(reach('find "$HOME" -name x')).toEqual([null])
    expect(reach('cd $(git rev-parse --show-toplevel) && find .')).toEqual([null, null])
    expect(reach('cd - && ls')).toEqual([null, null])
    expect(reach('cd `pwd`/x && ls')).toEqual([null, null])
    expect(reach('ls ~bob/x')).toEqual([null])
    expect(reach('ls //server/share')).toEqual([null])
    expect(reach('ls src*/../..')).toEqual([null])
    expect(reach('ls {..,.}/../..')).toEqual([null])
  })

  it('reads a create or change target with a wildcard or a brace as unknown', () => {
    expect(reach('rm *.log')).toEqual([null])
    expect(reach('mkdir {a,b}')).toEqual([null])
    expect(reach('cat *.log')).toEqual(['D:\\work\\project'])
  })

  it('ignores the words of other commands, quoted text and heredoc bodies', () => {
    expect(reach('echo find /')).toEqual([])
    expect(reach('grep -r "cd /" .')).toEqual(['D:\\work\\project'])
    expect(reach('findstr /c:foo bar.txt')).toEqual([])
    expect(reach('git commit -m "note\nfind / is refused"')).toEqual([])
    expect(reach("cat > n.md <<'EOF'\nfind / -name x\ncd /c\nEOF")).toEqual(['D:\\work\\project\\n.md'])
    expect(reach('npm test 2>&1 | tail -n 30')).toEqual([])
    expect(reach('grep -e cd -e / src')).toEqual(['D:\\work\\project\\src'])
  })

  it('names a nested command line without reading inside it', () => {
    for (const line of ['bash -c "ls E:/"', 'sh -c "rm x"', 'cmd /c dir E:\\', "pwsh -Command 'gci C:/'", 'python -c "print(1)"', 'node -e 1', 'eval "ls /e"']) {
      const reading = read(line)
      expect(reading.nested, line).toHaveLength(1)
      expect(reading.reach, line).toEqual([])
    }
    expect(read('python script.py -c cfg').nested).toEqual([])
    expect(read('bash build.sh').nested).toEqual([])
  })

  it('marks a removal of a root or the home directory as dangerous', () => {
    const dangerous = (line: string) => read(line).reach.some(r => r.dangerous)
    expect(dangerous('rm -rf /')).toBe(true)
    expect(dangerous('rm -rf /c')).toBe(true)
    expect(dangerous('rm -rf ~')).toBe(true)
    expect(dangerous('rm -rf ~/*')).toBe(true)
    expect(dangerous('rm -rf C:/*')).toBe(true)
    expect(dangerous('rm -rf build')).toBe(false)
    expect(dangerous('rm -rf ~/tmp')).toBe(false)
  })

  it('counts directory changes and keeps a plainly written leading cd', () => {
    expect(read('cd ./src && rm x')).toMatchObject({ changes: 1, leadingChange: 'D:\\work\\project\\src' })
    expect(read('cd D:/work/project/src && rm x | tee y')).toMatchObject({ leadingChange: 'D:\\work\\project\\src' })
    expect(read('cd .. && ls').leadingChange).toBe('D:\\work')
    for (const line of ['cd src && rm x', 'cd ./a/../b && rm x', 'cd "$D" && rm x', 'ls && cd ./src && rm x', 'cd ./a && cd ./b && rm x']) {
      expect(read(line).leadingChange, line).toBeUndefined()
    }
    expect(read('cd ./src && rm x').withoutChange).toBeUndefined()
  })

  it('reads the rest of a line from the start when it may run without the opening cd', () => {
    for (const line of ['cd ./src; rm x', 'cd ./src || rm x', 'cd ./src && rm x; ls', 'cd ./src\nrm x', 'cd ./src && rm x &']) {
      const reading = read(line)
      expect(reading.leadingChange, line).toBe('D:\\work\\project\\src')
      expect(reading.withoutChange?.find(r => r.op === 'change')?.path, line).toBe('D:\\work\\project\\x')
    }
  })

  it('reads more nested-line spellings', () => {
    for (const line of ['cmd //c "rd /s /q E:\\x"', 'bash -o pipefail -c "find /"', 'bash -lc "ls"', 'powershell "gci C:\\"']) {
      expect(read(line).nested, line).toHaveLength(1)
    }
    expect(read('pwsh -File build.ps1').nested).toEqual([])
    expect(read('pwsh build.ps1').nested).toEqual([])
  })

  it('undoes a cd made inside a subshell or a pipeline stage', () => {
    expect(reach('(cd sub); ls ..')).toEqual(['D:\\work\\project\\sub', 'D:\\work'])
    expect(reach('cd sub | ls ..')).toEqual(['D:\\work\\project\\sub', 'D:\\work'])
  })

  it('reads env -C as a directory change for its command, and xargs targets as unknown', () => {
    expect(reach('env -C /e/other ls')).toEqual(['E:\\other', 'E:\\other'])
    expect(reach('echo E:/x | xargs rm -rf')).toEqual([null])
  })

  it('steps over -- in a cd', () => {
    expect(reach('cd -- /e/other && find .')).toEqual(['E:\\other', 'E:\\other'])
  })

  it('marks a removal of the home directory by variable as dangerous', () => {
    for (const line of ['rm -rf "$HOME"', 'rm -rf $HOME/*', 'rm -rf ${HOME}/']) {
      expect(read(line).reach.some(r => r.dangerous), line).toBe(true)
    }
  })

  it('reads redirect targets as writes and input redirects as reads', () => {
    expect(ops('echo x > F:/locked/a.txt')).toEqual(['change:F:\\locked\\a.txt'])
    expect(ops('echo x >> log.txt 2>&1')).toEqual(['change:D:\\work\\project\\log.txt'])
    expect(ops('make 2> F:/locked/err.txt')).toEqual(['change:F:\\locked\\err.txt'])
    expect(ops('sort < E:/secret/key')).toEqual(['read:E:\\secret\\key'])
    expect(ops("'x' > F:\\locked\\a.txt", 'powershell')).toEqual(['change:F:\\locked\\a.txt'])
  })

  it('marks only tree walks as deep', () => {
    const deep = (line: string, dialect: ShellDialect = 'bash') => read(line, dialect).reach.map(r => Boolean(r.deep))
    expect(deep('cd src && ls')).toEqual([false, false])
    expect(deep('find . && ls -R && du && grep -r x .')).toEqual([true, true, true, true])
    expect(deep('Get-ChildItem src; gci -Recurse src', 'powershell')).toEqual([false, true])
  })

  it('marks a PowerShell removal of the home directory by variable as dangerous', () => {
    for (const line of ['Remove-Item -Recurse -Force $env:USERPROFILE', 'rm -r $HOME', 'Remove-Item "$env:USERPROFILE"']) {
      expect(read(line, 'powershell').reach.some(r => r.dangerous), line).toBe(true)
    }
    expect(read('Remove-Item $env:TEMP\\x', 'powershell').reach.some(r => r.dangerous)).toBe(false)
  })

  it('keeps the pattern of a read glob for rule matching', () => {
    expect(read('cat .env*').reach[0]).toMatchObject({ path: 'D:\\work\\project', pattern: 'D:\\work\\project\\.env*' })
  })

  it('flags relative paths named after a directory change', () => {
    const after = read('cd /e && cat a.txt && cat /e/b.txt').reach.map(r => Boolean(r.afterChange))
    expect(after).toEqual([false, true, false])
  })

  it('reads a substitution from every directory the line passes through', () => {
    expect(reach('echo $(find .. -name x) && cd src')).toEqual([
      'D:\\work\\project\\src',
      'D:\\work',
      'D:\\work\\project',
    ])
  })

  it('stops reading find paths at the first expression word', () => {
    expect(reach('find . -path / -prune')).toEqual(['D:\\work\\project'])
  })
})

describe('readShellLine, PowerShell on Windows', () => {
  it.each([
    ['Get-ChildItem -Recurse', ['D:\\work\\project']],
    ['Get-ChildItem C:\\ -Recurse -Filter *.log', ['C:\\']],
    ['gci -Path E:\\data', ['E:\\data']],
    ['Get-ChildItem -LiteralPath "D:\\a b"', ['D:\\a b']],
    ['dir \\', ['D:\\']],
    ['Set-Location ..\\..; Get-ChildItem', ['D:\\', 'D:\\']],
    ['cd src; ls', ['D:\\work\\project\\src', 'D:\\work\\project\\src']],
    ['Get-Content C:\\x.txt; Write-Output "cd C:\\"', ['C:\\x.txt']],
    ['Select-String -Pattern x -Path E:\\a.txt', ['E:\\a.txt']],
  ])('%j', (command, expected) => {
    expect(reach(command, 'powershell')).toEqual(expected)
  })

  it('tells PowerShell reads from creates and changes', () => {
    expect(ops('New-Item -ItemType Directory E:\\new', 'powershell')).toEqual(['create:E:\\new'])
    expect(ops('Remove-Item -Recurse E:\\old', 'powershell')).toEqual(['change:E:\\old'])
    expect(ops('Copy-Item a.txt -Destination E:\\b.txt', 'powershell')).toEqual([
      'read:D:\\work\\project\\a.txt',
      'change:E:\\b.txt',
    ])
    expect(ops('Set-Content E:\\a.txt hi', 'powershell')).toEqual(['change:E:\\a.txt'])
  })

  it('steps over the value of a parameter it does not list', () => {
    expect(reach('Get-ChildItem -ErrorAction SilentlyContinue C:\\ -Recurse', 'powershell')).toEqual(['C:\\'])
    expect(ops('Remove-Item -ErrorAction SilentlyContinue E:\\data\\x', 'powershell')).toEqual(['change:E:\\data\\x'])
    expect(reach('Get-ChildItem -Force E:\\data', 'powershell')).toEqual(['E:\\data'])
  })

  it('keeps a plainly written leading Set-Location', () => {
    expect(read('Set-Location ./src && Remove-Item x', 'powershell').leadingChange).toBe('D:\\work\\project\\src')
  })

  it('reports a variable path as null and names Invoke-Expression as nested', () => {
    expect(reach('Get-ChildItem $env:TEMP', 'powershell')).toEqual([null])
    expect(read('Invoke-Expression "gci C:/"', 'powershell').nested).toHaveLength(1)
  })
})

describe('readShellLine, Bash on a POSIX host', () => {
  it('reads / as the filesystem root, not a foreign path', () => {
    expect(reach('find / -name x', 'bash', POSIX)).toEqual(['/'])
    expect(reach('cd ../other && ls', 'bash', POSIX)).toEqual(['/home/me/other', '/home/me/other'])
  })
})
