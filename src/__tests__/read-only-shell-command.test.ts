import { describe, expect, it } from 'vitest'
import { isReadOnlyShellCommand } from '../permissions/readOnlyShellCommand'
import type { ShellKind } from '../utils/shellWords'

// The deny-by-default classifier plan mode, acceptEdits and the shell rule
// composition rely on (F-13). It must never pass a command that writes or
// runs something else; refusing a harmless command is acceptable.

function readOnly(shell: ShellKind, ok: readonly string[]): void {
  for (const cmd of ok) it(`${shell}: ${cmd}`, () => expect(isReadOnlyShellCommand(cmd, shell)).toBe(true))
}
function notReadOnly(shell: ShellKind, no: readonly string[]): void {
  for (const cmd of no) it(`${shell}: ${cmd}`, () => expect(isReadOnlyShellCommand(cmd, shell)).toBe(false))
}

describe('isReadOnlyShellCommand', () => {
  describe('allows read-only commands', () => {
    readOnly('bash', [
      'ls',
      'ls -la src',
      'cat package.json',
      'head -50 file.ts',
      'tail -n 100 log.txt',
      'wc -l src/index.ts',
      'pwd',
      'whoami',
      'which node',
      'echo hello',
      'echo exit $?',
      'grep -rn pattern src',
      'rg "foo bar" src',
      'sort file | uniq',
      'sort -u -k2 file',
      'uniq -c counts.txt',
      'xxd file.bin',
      'tree -L 2 src',
      'date',
      'date +%Y-%m-%d',
      'date -u +%s',
      'hostname',
      'env',
      'printenv PATH',
      'cat a.txt | grep needle | head -5',
      "grep '<div>' index.html",
      'grep "a;b" file',
      "echo 'a$(b)c'",
      'echo $HOME ${HOME}',
    ])
  })

  describe('allows read-only git / gh subcommands', () => {
    readOnly('bash', [
      'git status',
      'git log --oneline -20',
      'git diff HEAD~1',
      'git show abc123',
      'git blame src/x.ts',
      'git rev-parse HEAD',
      'git ls-files',
      'git --no-pager log',
      'git reflog',
      'git reflog show main',
      'git branch',
      'git branch --show-current',
      'git branch -a -v',
      'git remote -v',
      'git config --get user.name',
      'git config --list',
      'git config get user.name',
      'git status && git log --oneline',
      'git diff ; git status',
      'ls -la 2>/dev/null',
      'git status 2>&1 | grep clean',
      'git rev-parse HEAD 2>&-',
      'gh pr view 12',
      'gh pr list',
      'gh pr list --state open --limit 5',
      'gh run list',
      'gh issue view 3',
    ])
  })

  describe('allows read-only PowerShell cmdlets and aliases', () => {
    readOnly('powershell', [
      'Get-ChildItem',
      'Get-ChildItem -Recurse src',
      'gci',
      'Get-Content file.txt',
      'gc README.md',
      'Select-String -Path *.ts -Pattern foo',
      'Test-Path src',
      'Get-Location',
      'Get-Command npm',
      'Get-ChildItem $env:USERPROFILE',
      'git rev-parse HEAD 2>$null',
      'git status 2>&1 | Select-String clean',
      'Get-Process | Out-Null',
      "Write-Output 'it''s (fine)'",
    ])
  })

  describe('allows the entries added to the read-only list', () => {
    readOnly('bash', [
      'find . -name marker.txt',
      'find src -type f -newer a.txt -print',
      'node -v',
      'node --version',
      'python --version',
      'python3 -V',
      'npm --version',
      'git --version',
      'sed -n 1,20p file.txt',
      "sed -n '/start/,/end/p' notes.md",
      "sed -n -e '5p' -e '$p' a.txt",
      "sed -nE '10,+5p;20q' log.txt",
      'sleep 2',
      'exit',
      'exit 1',
      'cd .',
      'cd . && git status',
    ])
    readOnly('powershell', ['Start-Sleep -Seconds 2', 'sleep 1', 'exit', 'Set-Location .', 'node -v', 'pwd'])
  })

  describe('denies mutating / executing commands', () => {
    notReadOnly('bash', [
      'rm -rf build',
      'mv a b',
      'cp a b',
      'touch new.txt',
      'mkdir dir',
      'chmod +x x',
      'dd if=a of=b',
      'tee out.txt',
      'xargs rm',
      'sed -i s/a/b/ f',
      'awk "{print}" f',
      'npm install',
      'node script.js',
      'python x.py',
      'curl http://x -o f',
      'wget http://x',
      'find . -delete',
      'find . -name x -exec rm {} ;',
      'find . -execdir ls ;',
      'find . -fprint out.txt',
      'find . -fls out.txt',
      './ls',
      '/bin/rm x',
      'l* -la',
      '$CMD status',
      '{ rm x; }',
    ])
  })

  describe('denies mutating git / gh subcommands', () => {
    notReadOnly('bash', [
      'git push',
      'git commit -m wip',
      'git add .',
      'git checkout main',
      'git reset --hard',
      'git stash',
      'git branch -d x',
      'git branch newbranch',
      'git remote add origin url',
      'git config user.name x',
      'git config --add --get x y',
      'git tag v1.0',
      'git pull',
      'git fetch',
      'git log --output=/tmp/x',
      'git diff --output=out.txt',
      'git show HEAD --output out.txt',
      'git log --outp=x',
      'git --no-pager diff --output=x',
      'git diff --ext-diff',
      'git log >&out.txt',
      'git status 2>&out.log',
      'git -c core.pager=evil log',
      'git -c diff.external=mycmd diff',
      "git -c core.pager='less x' log",
      'git --git-dir=/elsewhere/.git log',
      'git --exec-path=. log',
      'gh pr create',
      'gh pr merge 1',
      'gh api -X POST /repos/x',
    ])
  })

  describe('denies redirection / chaining / substitution / sudo', () => {
    notReadOnly('bash', [
      'echo hi > out.txt',
      'echo hi >> out.txt',
      'echo hi > nul',
      'cat < in.txt',
      'cat <<< text',
      'ls ; rm x',
      'ls && rm x',
      'ls || rm x',
      'ls & rm x',
      'git status & rm x',
      'ls &',
      '(ls)',
      'cat <(rm x)',
      'cat "$(rm x)"',
      'echo `rm x`',
      'echo $((1 + $(rm x)))',
      'echo ${x:-`rm x`}',
      'sudo ls',
      'git log | tee out.txt',
      'ls |',
      '| ls',
      'ls ;; ls',
      'git rev-parse HEAD 2>$null',
    ])
  })

  describe('denies PowerShell expressions, calls and assignments', () => {
    notReadOnly('powershell', [
      "Select-Object @{n='x';e={Remove-Item y}}",
      'Get-ChildItem $(Remove-Item x)',
      '$env:PATH = "."; ls',
      '& rm x',
      '. ./profile.ps1',
      'Remove-Item x',
      'Get-ChildItem | Remove-Item',
      'ls > out.txt',
    ])
  })

  describe('denies unknown / malformed input', () => {
    it('unknown command', () => expect(isReadOnlyShellCommand('frobnicate x', 'bash')).toBe(false))
    it('empty string', () => expect(isReadOnlyShellCommand('', 'bash')).toBe(false))
    it('whitespace only', () => expect(isReadOnlyShellCommand('   ', 'powershell')).toBe(false))
    it('multi-line', () => expect(isReadOnlyShellCommand('ls\nrm x', 'bash')).toBe(false))
    it('non-string', () => {
      expect(isReadOnlyShellCommand(undefined, 'bash')).toBe(false)
      expect(isReadOnlyShellCommand(null, 'bash')).toBe(false)
      expect(isReadOnlyShellCommand(42, 'powershell')).toBe(false)
    })
  })

  describe('refuses commands that look read-only but write or run code', () => {
    describe('a wrapper runs the command after it', () => {
      notReadOnly('bash', ['env rm -rf x', 'env -i rm x', 'env FOO=1 git push'])
    })
    describe('a leading assignment changes what the command does', () => {
      notReadOnly('bash', ['GIT_EXTERNAL_DIFF=x git diff', 'PATH=. ls', 'FOO=bar ls'])
    })
    describe('an escaped quote does not open a quoted span', () => {
      notReadOnly('bash', ['echo \\" ; rm x \\"', "echo \\' && rm x \\'"])
    })
    describe('PowerShell script blocks and parenthesised expressions run code', () => {
      notReadOnly('powershell', [
        'Get-ChildItem | Where-Object { Remove-Item x }',
        'Write-Output (Remove-Item x)',
        'Get-Item $x.Delete()',
      ])
    })
    describe('commands that write or execute with some arguments', () => {
      notReadOnly('bash', [
        'sort -o out.txt in.txt',
        'sort -uo out.txt in.txt',
        'sort --output=out.txt in.txt',
        'sort --out=out.txt in.txt',
        'sort --compress-program=evil big.txt',
        'uniq in.txt out.txt',
        'xxd in.bin out.hex',
        'xxd -r in.hex out.bin',
        'tree -o listing.txt',
        'tree -R -H . src',
        'date -s 2020-01-01',
        'date --set=2020-01-01',
        'date 010112002020',
        'hostname newname',
        'hostname -F /etc/hostname',
        'rg --pre ./evil.sh pattern',
        'rg --pre=./evil.sh pattern',
        'file -C -m magic',
        'sort $OPTS in.txt',
        'rg foo *',
      ])
    })
    describe('git reflog expire / delete drop entries', () => {
      notReadOnly('bash', [
        'git reflog expire --expire=now --all',
        'git reflog delete HEAD@{1}',
        'git --no-pager reflog expire --all',
      ])
    })
    describe('gh option values are not the noun or verb', () => {
      notReadOnly('bash', ['gh pr --repo view merge 1', 'gh pr -R list merge 1', 'gh co view'])
    })
    describe('git -C changes the repository', () => {
      notReadOnly('bash', ['git -C /repo status', "git -C 'C:\\shift' branch --show-current", 'git -C . status'])
    })
    describe('quoting the tokenizer does not model', () => {
      notReadOnly('bash', ["echo $'\\'' ; rm x ; echo \\'", "echo $'a'"])
      notReadOnly('powershell', ["Write-Output ‘a' ; Remove-Item x ; '’", 'Write-Output “a”'])
    })
    describe('PowerShell background and call operators', () => {
      notReadOnly('powershell', ['ls & Remove-Item x', 'Get-ChildItem &', 'ls&Remove-Item x'])
      readOnly('powershell', ['git status && git log', 'git status 2>&1'])
    })
    describe('printf -v assigns through an evaluated subscript', () => {
      notReadOnly('bash', ["printf -v 'a[$(rm x)]' 1", 'printf $FMT x'])
      readOnly('bash', ["printf '%s\\n' \"$HOME\"", 'printf hello'])
    })
    describe('git branch options that set the upstream', () => {
      notReadOnly('bash', [
        'git branch --set-upstream-to=origin/main',
        'git branch -uorigin/main',
        'git branch --set-upstream-t=origin/main',
        'git branch --unset-up',
        'git branch --edit-desc',
        'git tag -d v1',
        'git remote --verbose add x',
      ])
      readOnly('bash', ['git branch -vv', 'git branch --list'])
    })
  })

  describe('the added entries stay narrow', () => {
    describe('version queries alone, cd only to the current directory, sed only printing', () => {
      notReadOnly('bash', [
        'pwd -P extra',
        'whoami --help',
        'node -v script.js',
        'node -e "require(\'fs\').rmSync(\'x\')"',
        'python -c "print(1)"',
        'go version',
        'cd src',
        'cd .. && git status',
        "sed -n 's/a/b/p' f",
        "sed -n '1p;w out' f",
        "sed -n '1e rm x' f",
        "sed -n -f script.sed f",
        'sed 1,5p f',
        "sed -n -i '1p' f",
      ])
    })
  })

  describe('dialects differ', () => {
    it('PowerShell cmdlets are not read-only for bash', () => {
      expect(isReadOnlyShellCommand('Get-ChildItem', 'bash')).toBe(false)
      expect(isReadOnlyShellCommand('Get-ChildItem', 'powershell')).toBe(true)
    })
    it('$null discards output only in PowerShell', () => {
      expect(isReadOnlyShellCommand('ls 2>$null', 'powershell')).toBe(true)
      expect(isReadOnlyShellCommand('ls 2>$null', 'bash')).toBe(false)
    })
    it('a brace is a script block in PowerShell, part of a word in bash', () => {
      expect(isReadOnlyShellCommand('git show HEAD@{1}', 'bash')).toBe(true)
      expect(isReadOnlyShellCommand('git show HEAD@{1}', 'powershell')).toBe(false)
    })
  })

  describe('brace expansion and splatting can hide an option', () => {
    notReadOnly('bash', [
      "printf {-v,'a[$(rm x)]'} 1",
      'sort {-o,out.txt} in.txt',
      'sed -n 1p {-i,f.txt}',
      'rg {--pre=./evil.sh,pat} .',
      'git log {--output=x,-1}',
      'tree {-o,out.txt}',
      'uniq {in,out}',
      'echo {1..3}',
      `sort "a'" {-o,out.txt} "'"`,
      `echo "it's" $'x'`,
    ])
    notReadOnly('bash', ["tree -Po '*' out.txt", 'tree -Lo 2 out.txt'])
    notReadOnly('powershell', ['rg @a', 'Get-ChildItem @params'])
    readOnly('bash', ["rg '{a,b}' src", 'grep "x{1,3}" f', 'tree -L 2'])
    readOnly('powershell', ["Write-Output 'user@host'"])
  })
})
