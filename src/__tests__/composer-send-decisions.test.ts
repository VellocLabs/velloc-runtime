/**
 * The composer's decisions around a send kept until the session is ready:
 * who takes a submit, what a press of Send does, and what counts as a
 * change to the draft a kept send was made with.
 */
import { describe, expect, it } from 'vitest'
import {
  composerDraftSignature,
  resolveComposerSubmit,
  resolveSendPress,
} from '../components/assistant-ui/composer-logic'

const draft = { hasPassages: false, text: 'hello', attachmentCount: 0 }
const empty = { hasPassages: false, text: '  ', attachmentCount: 0 }

describe('who takes a composer submit', () => {
  it('the library send in a ready session without quote cards, and where no hold is mounted', () => {
    expect(resolveComposerSubmit({ ...draft, hold: { ready: true, waiting: false } })).toBe('library')
    expect(resolveComposerSubmit({ ...draft, hold: null })).toBe('library')
  })

  it("the composer's send while the session is not ready", () => {
    expect(resolveComposerSubmit({ ...draft, hold: { ready: false, waiting: false } })).toBe('composer')
  })

  it('nobody while a send is kept: Enter pressed again leaves the kept send alone', () => {
    expect(resolveComposerSubmit({ ...draft, hold: { ready: false, waiting: true } })).toBe('ignore')
    expect(resolveComposerSubmit({ ...draft, hasPassages: true, hold: { ready: false, waiting: true } })).toBe('ignore')
  })

  it('nobody for an empty box in a session that is not ready', () => {
    expect(resolveComposerSubmit({ ...empty, hold: { ready: false, waiting: false } })).toBe('ignore')
  })

  it("the composer's send whenever quote cards ride along, a box holding only cards included", () => {
    expect(resolveComposerSubmit({ ...empty, hasPassages: true, hold: { ready: true, waiting: false } })).toBe('composer')
    expect(resolveComposerSubmit({ ...draft, hasPassages: true, hold: null })).toBe('composer')
  })

  it('an attachment alone is something to send', () => {
    expect(resolveComposerSubmit({ ...empty, attachmentCount: 1, hold: { ready: false, waiting: false } })).toBe('composer')
  })
})

describe('a press of Send', () => {
  it('drops a kept send, even where the button would otherwise be disabled', () => {
    expect(resolveSendPress({ ...draft, waiting: true, disabled: false })).toBe('cancel-kept')
    expect(resolveSendPress({ ...draft, waiting: true, disabled: true })).toBe('cancel-kept')
  })

  it('sends a draft with text, an attachment or a quote card', () => {
    expect(resolveSendPress({ ...draft, waiting: false, disabled: false })).toBe('send')
    expect(resolveSendPress({ ...empty, attachmentCount: 1, waiting: false, disabled: false })).toBe('send')
    expect(resolveSendPress({ ...empty, hasPassages: true, waiting: false, disabled: false })).toBe('send')
  })

  it('does nothing when disabled or when the box is empty', () => {
    expect(resolveSendPress({ ...draft, waiting: false, disabled: true })).toBe('ignore')
    expect(resolveSendPress({ ...empty, waiting: false, disabled: false })).toBe('ignore')
  })
})

describe('the draft a kept send was made with', () => {
  const base = { text: 'hello', attachmentIds: ['a1'], passageKeys: ['p1', 'p2'] }

  it('is the same for the same text, attachments and quote cards', () => {
    expect(composerDraftSignature({ ...base })).toBe(composerDraftSignature(base))
  })

  it('differs when the text or an attachment changes', () => {
    expect(composerDraftSignature({ ...base, text: 'hello!' })).not.toBe(composerDraftSignature(base))
    expect(composerDraftSignature({ ...base, attachmentIds: ['a2'] })).not.toBe(composerDraftSignature(base))
  })

  it('differs when one quote card is swapped for another, the count unchanged', () => {
    expect(composerDraftSignature({ ...base, passageKeys: ['p1', 'p3'] })).not.toBe(composerDraftSignature(base))
  })
})
