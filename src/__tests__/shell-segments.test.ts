/**
 * Shell rules one command at a time (F-13): splitting a line, which rule
 * "Always allow" offers, when a prefix rule may match the whole line, and how
 * deny and ask rules meet each command or a line that hides one.
 */
import { describe, expect, it } from 'vitest'
import {
  allowRuleBySegments,
  isNeutralSegment,
  lineWithoutCoveredCommands,
  ruleMatchesSomeCommand,
  ruleMayHideInLine,
  ruleMayMatchWholeLine,
  shellSegments,
} from '../permissions/shellSegments'
import { shellRulesLabel, suggestShellRules } from '../permissions/shellRuleSuggestions'
import { formatRuleText } from '../permissions/ruleText'
import { permissionSuggestionsOf } from '../lifecycleHooks/permissionRequestHooks'

const texts = (command: string, tool = 'Bash') => shellSegments(command, tool)?.map(s => s.text) ?? null

describe('shellSegments', () => {
  it('splits a line at && || ; | & and keeps each command as written', () => {
    expect(texts('cd /d/x && node a.ts --grep "@F 1" > out.log 2>&1; echo exit $?')).toEqual([
      'cd /d/x',
      'node a.ts --grep "@F 1" > out.log 2>&1',
      'echo exit $?',
    ])
    expect(texts('a || b | c & d &')).toEqual(['a', 'b', 'c', 'd'])
    expect(texts('Get-Date; node a.js *> out.log', 'PowerShell')).toEqual(['Get-Date', 'node a.js *> out.log'])
  })

  it('does not split a line with a nested line, a subshell or an empty command', () => {
    expect(texts('ls $(pwd) | wc -l')).toBeNull()
    expect(texts('a; (b)')).toBeNull()
    expect(texts('a;; b')).toBeNull()
    expect(texts('ls', 'Read')).toBeNull()
  })

  it('splits at an unquoted line break and keeps a quoted one inside its word', () => {
    expect(texts('a\nb')).toEqual(['a', 'b'])
    expect(texts('git add x\r\nrm y')).toEqual(['git add x', 'rm y'])
    const code = 'python3 -c "\nimport pathlib\nprint(1)\n"'
    expect(texts(code)).toEqual([code])
    expect(texts(`${code} && git push`)).toEqual([code, 'git push'])
    expect(texts("node -e '\nconsole.log(1)\n'")).toEqual(["node -e '\nconsole.log(1)\n'"])
    expect(texts('python -c "\nprint(1)\n"; Get-Date', 'PowerShell')).toEqual(['python -c "\nprint(1)\n"', 'Get-Date'])
  })

  it('starts no command at a blank line, a line break after an operator, or a comment line', () => {
    expect(texts('npm test &&\nnpm run build')).toEqual(['npm test', 'npm run build'])
    expect(texts('git add x\n\ngit commit -m m\n')).toEqual(['git add x', 'git commit -m m'])
    expect(texts('# build it\nnpm run build')).toEqual(['npm run build'])
    expect(suggestShellRules('Bash', '# build it\nnpm run build')).toEqual(['Bash(npm run:*)'])
  })

  it('does not split a line whose heredoc or here-string body spans lines', () => {
    expect(texts('cat <<EOF\nrm x\nEOF\ngit push --force')).toBeNull()
    expect(allowRuleBySegments('Bash', 'cat <<EOF\nrm x\nEOF\ngit push --force', ['Bash(rm:*)'], [])).toBeUndefined()
    expect(texts('$s = @"\nsay "hi"\nrm x\n"@; git push', 'PowerShell')).toBeNull()
    expect(texts('cat <<< "a"; ls')).toEqual(['cat <<< "a"', 'ls'])
  })

  it('does not split a Bash command group; PowerShell braces are script blocks', () => {
    expect(texts('{ rm x; }')).toBeNull()
    expect(texts('ls && { rm x; }')).toBeNull()
    expect(texts('echo { x }')).toEqual(['echo { x }'])
  })

  it('keeps the words after a leading redirection as operands', () => {
    expect(shellSegments('>/dev/null rm x', 'Bash')![0]!.operands.map(w => w.text)).toEqual(['rm', 'x'])
    expect(shellSegments('rm x 2>&1 y', 'Bash')![0]!.operands.map(w => w.text)).toEqual(['rm', 'x', 'y'])
  })

  it('takes a plain directory change and a read-only command as neutral, a wrapper not', () => {
    const neutral = (command: string) => isNeutralSegment(shellSegments(command, 'Bash')![0]!, 'Bash')
    expect(neutral('cd ./src')).toBe(true)
    expect(neutral('echo exit $?')).toBe(true)
    expect(neutral('git status')).toBe(true)
    expect(neutral('env rm -rf x')).toBe(false)
    expect(neutral('rm x')).toBe(false)
    expect(neutral('cat a > b')).toBe(false)
  })
})

describe('suggestShellRules', () => {
  it('offers the exact line for git with an option before its subcommand', () => {
    const line = 'git -C "D:/work/sub" diff -- a.txt'
    expect(suggestShellRules('Bash', line)).toEqual([`Bash(${line})`])
    expect(suggestShellRules('Bash', 'git -c core.pager=x log')).toEqual(['Bash(git -c core.pager=x log)'])
    expect(suggestShellRules('PowerShell', 'git -C sub push')).toEqual(['PowerShell(git -C sub push)'])
    expect(suggestShellRules('Bash', 'rm -rf build')).toEqual(['Bash(rm:*)'])
  })

  it('offers <command> <subcommand>:* when the second word names a subcommand', () => {
    expect(suggestShellRules('Bash', 'git push origin main')).toEqual(['Bash(git push:*)'])
    expect(suggestShellRules('Bash', 'npm run build --silent')).toEqual(['Bash(npm run:*)'])
    expect(suggestShellRules('Bash', 'docker compose up -d')).toEqual(['Bash(docker compose:*)'])
    expect(suggestShellRules('Bash', 'rm -rf build')).toEqual(['Bash(rm:*)'])
    expect(suggestShellRules('PowerShell', 'bun run dev')).toEqual(['PowerShell(bun run:*)'])
    expect(suggestShellRules('Bash', 'cd ./app && cargo build --release > b.log 2>&1; echo $?')).toEqual([
      'Bash(cargo build:*)',
    ])
  })

  it('offers <command>:* when the second word is not a subcommand', () => {
    expect(suggestShellRules('Bash', 'python train.py --epochs 3')).toEqual(['Bash(python:*)'])
    expect(suggestShellRules('Bash', 'node -e "1"')).toEqual(['Bash(node:*)'])
    expect(suggestShellRules('Bash', 'mvn exec:java')).toEqual(['Bash(mvn:*)'])
    expect(suggestShellRules('Bash', 'ls')).toEqual(['Bash(ls:*)'])
    expect(suggestShellRules('PowerShell', 'Get-ChildItem C:\\work')).toEqual(['PowerShell(Get-ChildItem:*)'])
  })

  it('steps over harmless leading settings and keeps the rest exact', () => {
    expect(suggestShellRules('Bash', 'NODE_ENV=production npm run build')).toEqual(['Bash(NODE_ENV=production npm run:*)'])
    expect(allowRuleBySegments('Bash', 'NODE_ENV=production npm run build && make', ['Bash(NODE_ENV=production npm run:*)', 'Bash(make:*)'], [])).toBe(
      'Bash(NODE_ENV=production npm run:*)',
    )
    for (const command of ['FOO=1 npm run build', 'TERM=/x/y npm test', 'npm  run build']) {
      expect(suggestShellRules('Bash', command), command).toEqual([formatRuleText({ toolName: 'Bash', ruleContent: command })])
    }
  })

  it('offers only the exact line when a command is named by path or runs another command', () => {
    const cases: Array<[string, string]> = [
      ['Bash', 'bash deploy.sh && git push'],
      ['Bash', './build.sh && git push'],
      ['Bash', 'timeout 5 make all'],
      ['Bash', 'sudo apt install x'],
      ['Bash', 'xargs rm < list'],
      ['Bash', 'eval "$CMD"'],
      ['PowerShell', '.\\deploy.ps1; git push'],
      ['PowerShell', 'pwsh -File x.ps1'],
      ['PowerShell', 'git push; & .\\deploy.ps1'],
      ['PowerShell', 'Invoke-Expression $s'],
    ]
    for (const [tool, command] of cases) {
      expect(suggestShellRules(tool, command), command).toEqual([formatRuleText({ toolName: tool, ruleContent: command })])
    }
    expect(suggestShellRules('Bash', 'cd ./src && ls')).toEqual(['Bash(cd ./src && ls)'])
  })

  it('offers one rule per command that needs one, without repeats', () => {
    expect(suggestShellRules('Bash', 'npm test && rm -rf dist && npm test --watch')).toEqual([
      'Bash(npm test:*)',
      'Bash(rm:*)',
    ])
  })

  it('offers at most five rules; a line needing more gets the exact line', () => {
    const five = 'git add x && git commit -m m && git push && gh pr create && npm run build'
    expect(suggestShellRules('Bash', five)).toEqual([
      'Bash(git add:*)',
      'Bash(git commit:*)',
      'Bash(git push:*)',
      'Bash(gh pr:*)',
      'Bash(npm run:*)',
    ])
    const six = `${five} && make dist`
    expect(suggestShellRules('Bash', six)).toEqual([`Bash(${six})`])
  })

  it('offers a prefix for a command whose quoted argument spans lines, and that rule allows it', () => {
    const code = "python3 -c \"\nimport pathlib\np=pathlib.Path(r'C:\\x\\a.js')\nprint(1)\n\""
    expect(suggestShellRules('Bash', code)).toEqual(['Bash(python3:*)'])
    expect(ruleMayMatchWholeLine('Bash(python3:*)', code, 'Bash')).toBe(true)
    expect(ruleMayMatchWholeLine('Bash(python3:*)', 'python3 -c "1"\nrm -rf x', 'Bash')).toBe(false)
    expect(suggestShellRules('Bash', 'npm test\nmake dist')).toEqual(['Bash(npm test:*)', 'Bash(make dist:*)'])
  })

  it('labels the rules as the ask shows them', () => {
    expect(shellRulesLabel(['Bash(npm run:*)'])).toBe('npm run *')
    expect(shellRulesLabel(['Bash(git add:*)', 'Bash(rm x)'])).toBe('git add *, rm x')
    expect(shellRulesLabel(['PowerShell(Get-ChildItem:*)'])).toBe('Get-ChildItem *')
    expect(shellRulesLabel(['Bash'])).toBeNull()
    expect(shellRulesLabel(['WebFetch(domain:a.com)'])).toBeNull()
  })

  it('offers rules that allow the line they came from and not a different script', () => {
    const line = 'cd ./app && npm run build && git push'
    const rules = suggestShellRules('Bash', line)
    expect(allowRuleBySegments('Bash', line, rules, [])).toBe('Bash(npm run:*)')
    expect(allowRuleBySegments('Bash', 'cd ./app && npm run deploy && git push', rules, [])).toBe('Bash(npm run:*)')
    expect(allowRuleBySegments('Bash', 'cd ./app && npm run deploy && rm -rf /', rules, [])).toBeUndefined()
  })

  it('hands every rule to PermissionRequest hooks as one addRules', () => {
    expect(
      permissionSuggestionsOf({ suggestedRule: 'Bash(a b:*)', suggestedRules: ['Bash(a b:*)', 'Bash(rm x)'] }),
    ).toEqual([
      {
        type: 'addRules',
        rules: [
          { toolName: 'Bash', ruleContent: 'a b:*' },
          { toolName: 'Bash', ruleContent: 'rm x' },
        ],
        behavior: 'allow',
        destination: 'localSettings',
      },
    ])
  })
})

describe('allow rules one command at a time', () => {
  const allow = ['Bash(node tool.js:*)']

  it('lets a prefix or wildcard rule match the whole line only when it is one command', () => {
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x', 'Bash')).toBe(true)
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x; rm -rf y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x | tee y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x\nrm y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine('Bash(node *)', 'node a && rm y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine('Bash(node a && rm y)', 'node a && rm y', 'Bash')).toBe(true)
  })

  it('allows a line whose commands are each covered or neutral, at least one covered', () => {
    expect(allowRuleBySegments('Bash', 'cd ./src && node tool.js --x; echo $?', allow, [])).toBe(allow[0])
    expect(allowRuleBySegments('Bash', 'cd ./src && ls', allow, [])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; rm y', allow, [])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; rm y', allow, ['Bash(rm y)'])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; echo hi', allow, ['Bash(echo:*)'])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js', allow, [])).toBeUndefined()
  })

  it('leaves the uncovered commands of a line for the path check', () => {
    expect(lineWithoutCoveredCommands('Bash', 'cd ./src && node tool.js > x.log; rm y', allow)).toBe(
      'cd ./src && echo; rm y',
    )
  })
})

describe('deny and ask rules one command at a time', () => {
  const rm = 'Bash(rm:*)'
  const meets = (command: string, rule = rm, tool = 'Bash') => ruleMatchesSomeCommand(rule, command, tool)
  const hides = (command: string, rule = rm, tool = 'Bash') => ruleMayHideInLine(rule, command, tool)

  it('matches any one command of the line as written', () => {
    expect(meets('ls && rm x')).toBe(true)
    expect(meets('echo a | rm x')).toBe(true)
    expect(meets('rm x')).toBe(true)
    expect(meets('ls; echo rm x')).toBe(false)
    expect(meets('rmdir x; ls')).toBe(false)
    expect(meets('ls && rm x', 'Bash(rm x)')).toBe(true)
  })

  it('steps over assignments, wrappers and redirections', () => {
    expect(meets('FOO=1 rm x')).toBe(true)
    expect(meets('timeout 5 rm x')).toBe(true)
    expect(meets('env A=1 sudo -u root rm x')).toBe(true)
    expect(meets('nice -n 10 rm x')).toBe(true)
    expect(meets('find . | xargs -0 rm')).toBe(true)
    expect(meets('>/dev/null rm x')).toBe(true)
    expect(meets('ls; FOO=1 timeout 5 rm -rf x > log')).toBe(true)
    expect(meets('FOO=1 ls')).toBe(false)
    expect(meets('timeout 5 ls')).toBe(false)
  })

  it('follows a nested shell of the same dialect only', () => {
    expect(meets("bash -c 'ls; rm x'")).toBe(true)
    expect(meets(`sh -c "FOO=1 rm x"`)).toBe(true)
    expect(meets("bash -c 'ls'")).toBe(false)
    expect(meets("bash -c 'rm x'", 'PowerShell(rm:*)', 'Bash')).toBe(false)
    expect(meets('pwsh -Command "Remove-Item x"', 'PowerShell(Remove-Item:*)', 'PowerShell')).toBe(true)
  })

  it('matches a PowerShell command as written, with no stepping over', () => {
    expect(meets('Get-Date; Remove-Item x', 'PowerShell(Remove-Item:*)', 'PowerShell')).toBe(true)
    expect(meets('Get-Date; Remove-Item x', 'Bash(Remove-Item:*)', 'PowerShell')).toBe(false)
  })

  it('may hide a rule on a line that does not split, when the rule names a word of it', () => {
    expect(meets('{ rm x; }')).toBe(false)
    expect(hides('{ rm x; }')).toBe(true)
    expect(hides('echo $(rm x)')).toBe(true)
    expect(hides('ls\nrm x')).toBe(false)
    expect(meets('ls\nrm x')).toBe(true)
    expect(meets('ls\ngit push origin', 'Bash(git push:*)')).toBe(true)
    expect(hides("cmd /c rm x")).toBe(true)
    expect(hides("bash -c 'echo $(rm x)'")).toBe(true)
    expect(hides('{ ls; }')).toBe(false)
    expect(hides('echo $(ls) form')).toBe(false)
    expect(hides('ls && rm x')).toBe(false)
    expect(hides('echo $(ls)', 'Bash(*rm*)')).toBe(true)
    expect(hides('echo $(rm x)', 'Bash')).toBe(false)
    expect(hides('echo $(rm x)', 'PowerShell(rm:*)')).toBe(false)
    expect(hides('echo $(rm x)', rm, 'Read')).toBe(false)
  })

  it('looks for the rule text up to its first wildcard, not only the command name', () => {
    const push = 'Bash(git push:*)'
    expect(hides('git commit -m "$(cat notes.txt)"', push)).toBe(false)
    expect(hides('echo $(git  push origin)', push)).toBe(true)
    expect(hides('{ git push; }', push)).toBe(true)
    expect(hides('echo $(ls)', 'Bash(git * --force)')).toBe(false)
    expect(hides('echo $(git x --force)', 'Bash(git * --force)')).toBe(true)
  })

  it('takes a backslash-escaped command as a word', () => {
    expect(hides('echo $(\\rm -rf x)')).toBe(true)
  })

  it('matches the command named with its directory', () => {
    expect(meets('/bin/rm x')).toBe(true)
    expect(meets('ls; sudo /usr/bin/rm -rf x')).toBe(true)
  })

  it('treats a nested shell it cannot read, eval and source as hiding commands', () => {
    expect(meets("bash -lc 'rm x'")).toBe(false)
    expect(hides("bash -lc 'rm x'")).toBe(true)
    expect(hides("sh -ec 'rm x'")).toBe(true)
    expect(hides("echo 'rm x' | bash")).toBe(true)
    expect(hides("eval 'rm x'")).toBe(true)
    expect(hides('bash build.sh')).toBe(false)
  })

  it('treats a nested script known only at run time as hiding its commands', () => {
    expect(meets('CMD=x; bash -c "$CMD"')).toBe(false)
    expect(hides('CMD="rm -rf x"; bash -c "$CMD"')).toBe(true)
    expect(hides('bash -c "$CMD"')).toBe(false)
  })

  it('stops an allow rule from admitting a line whose stripped command meets a blocking rule', () => {
    expect(allowRuleBySegments('Bash', 'node tool.js; timeout 5 rm y', ['Bash(node tool.js:*)'], [rm])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; echo hi', ['Bash(node tool.js:*)'], [rm])).toBe('Bash(node tool.js:*)')
  })
})
