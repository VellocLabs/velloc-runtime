import { describe, expect, it } from 'vitest'
import {
  HINT_MAX_CHARS,
  HINT_MAX_WORDS,
  HINT_REQUEST_OPENING,
  HINT_REQUEST_TEXT,
  acceptHintText,
} from '../composerHint/hintText'
import { composerHintOffered, takesComposerHint } from '../components/assistant-ui/composer-hint-context'

// The words of the composer hint (F-46): what the request asks for, which
// answers are shown, and when the composer offers and takes the line.

describe('the hint request', () => {
  it('opens with its own first line and names the answer for "nothing likely"', () => {
    expect(HINT_REQUEST_TEXT.startsWith(HINT_REQUEST_OPENING)).toBe(true)
    expect(HINT_REQUEST_TEXT).toContain('reply with exactly: none')
    expect(HINT_REQUEST_TEXT).toContain(`at most twelve words`)
    expect(HINT_MAX_WORDS).toBe(12)
  })
})

describe('acceptHintText', () => {
  it('keeps a short line written from the person\'s side', () => {
    expect(acceptHintText('run the tests again')).toBe('run the tests again')
    expect(acceptHintText('  yes, commit it  ')).toBe('yes, commit it')
    expect(acceptHintText('再跑一遍测试')).toBe('再跑一遍测试')
  })

  it('takes one pair of quotes off the whole line', () => {
    expect(acceptHintText('"push the branch"')).toBe('push the branch')
    expect(acceptHintText('「把分支推上去」')).toBe('把分支推上去')
    expect(acceptHintText('rename "foo" to "bar"')).toBe('rename "foo" to "bar"')
  })

  it('drops an empty answer and the answer for "nothing likely"', () => {
    for (const raw of ['', ' ', 'a', 'none', 'None.', 'NONE']) expect(acceptHintText(raw)).toBeNull()
  })

  it('drops more than one line or sentence', () => {
    expect(acceptHintText('run the tests\nthen commit')).toBeNull()
    expect(acceptHintText('Run the tests. Then commit.')).toBeNull()
    expect(acceptHintText('先跑测试。然后提交')).toBeNull()
  })

  it('drops a line that is too long', () => {
    expect(acceptHintText('one two three four five six seven eight nine ten eleven twelve')).not.toBeNull()
    expect(acceptHintText('one two three four five six seven eight nine ten eleven twelve thirteen')).toBeNull()
    expect(acceptHintText('x'.repeat(HINT_MAX_CHARS + 1))).toBeNull()
    expect(acceptHintText('测'.repeat(41))).toBeNull()
  })

  it('drops formatted or labelled text', () => {
    for (const raw of ['**run the tests**', '- run the tests', '1. run the tests', '# Next', 'Next message: run the tests', '下一步：跑测试']) {
      expect(acceptHintText(raw)).toBeNull()
    }
  })

  it('drops a line written from the model\'s side', () => {
    for (const raw of [
      "I'll run the tests now",
      'Let me check the build',
      'Would you like me to commit?',
      'Sure, running it',
      'Here is the summary',
      '我来跑一下测试',
      '需要我提交吗',
    ]) {
      expect(acceptHintText(raw)).toBeNull()
    }
  })

  it('drops bare praise or thanks and keeps praise that goes on to ask', () => {
    for (const raw of ['thanks', 'Thank you!', 'looks good', 'perfect', '谢谢', '太好了！']) {
      expect(acceptHintText(raw)).toBeNull()
    }
    expect(acceptHintText('perfect, now deploy it to staging')).toBe('perfect, now deploy it to staging')
  })

  it('drops the text of a failed call', () => {
    expect(acceptHintText('API Error: 529 overloaded')).toBeNull()
    expect(acceptHintText('rate limit reached')).toBeNull()
  })
})

describe('the composer\'s offer', () => {
  const idle = { isRunning: false, isBlocked: false, modSuggestion: null, modVirtualText: null }

  it('offers the hint only in an idle composer with no suggestion of a mod', () => {
    expect(composerHintOffered({ ...idle, hint: 'run the tests' })).toBe('run the tests')
    expect(composerHintOffered({ ...idle, hint: null })).toBeNull()
    expect(composerHintOffered({ ...idle, hint: '  ' })).toBeNull()
    expect(composerHintOffered({ ...idle, hint: 'x y', isRunning: true })).toBeNull()
    expect(composerHintOffered({ ...idle, hint: 'x y', isBlocked: true })).toBeNull()
    expect(composerHintOffered({ ...idle, hint: 'x y', modSuggestion: 'from a mod' })).toBeNull()
    expect(composerHintOffered({ ...idle, hint: 'x y', modVirtualText: { draft: 'gh', text: 'ghost' } })).toBeNull()
  })

  it('Tab or → takes the hint from an empty box only', () => {
    expect(takesComposerHint('Tab', '', 'run the tests')).toBe(true)
    expect(takesComposerHint('ArrowRight', '', 'run the tests')).toBe(true)
    expect(takesComposerHint('Enter', '', 'run the tests')).toBe(false)
    expect(takesComposerHint('Tab', 'typed', 'run the tests')).toBe(false)
    expect(takesComposerHint('Tab', '', null)).toBe(false)
  })
})
