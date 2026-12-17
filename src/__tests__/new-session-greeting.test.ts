import { describe, expect, it } from 'vitest'
import { greetingName, noteGreetingProfile, rememberedGreetingName, resetGreetingNameForTest } from '../components/assistant-ui/new-session-greeting'
import { en } from '../browser/webview/i18n/messages/en'

describe('the new-session greeting', () => {
  it('uses the preferred name, else the full name, else no name', () => {
    expect(greetingName({ callName: ' Max ', fullName: 'Max Zed' })).toBe('Max')
    expect(greetingName({ callName: '  ', fullName: 'Max Zed' })).toBe('Max Zed')
    expect(greetingName({ callName: '', fullName: '' })).toBe('')
    expect(greetingName(null)).toBe('')
  })

  it('a saved profile becomes the name the next new session starts with', () => {
    resetGreetingNameForTest()
    expect(rememberedGreetingName()).toBeNull()
    noteGreetingProfile({ callName: 'Maxine', fullName: 'Max Zed' })
    expect(rememberedGreetingName()).toBe('Maxine')
    noteGreetingProfile({ callName: '', fullName: '' })
    expect(rememberedGreetingName()).toBe('')
  })

  it('has a named and a plain line in the catalog', () => {
    expect(en['thread.greetingNamed']).toContain('{name}')
    expect(en['thread.greeting']).not.toContain('{name}')
  })
})
