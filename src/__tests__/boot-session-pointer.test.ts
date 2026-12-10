import { afterEach, describe, expect, it } from 'vitest'

import {
  isRestoredSessionPointer,
  bootSessionTemplateType,
  resolveBootSession,
  type BootSession,
} from '../browser/webview/bootSessionPointer'
import { createShellCreateSessionInitPayload } from '../browser/webview/shellSidebarActions'
import type { AgentRuntimeWorkerInitPayload } from '../browser/worker/workerProtocol'
import { __setTemplateChannelForTest } from '../prompting/templateRegistry'

/**
 * The boot pointer can be stale. An id restored from it is a hint (an absent record means stale); an id minted
 * here is real (an absent record means brand-new and must still be persisted, F-17). Both directions are pinned.
 */
describe('resolveBootSession', () => {
  const mint = () => 'minted-id'

  it('marks a session restored from the persisted pointer', () => {
    expect(
      resolveBootSession({
        storedSessionId: 'session-from-last-run',
        mintSessionId: mint,
      }),
    ).toEqual({ sessionId: 'session-from-last-run', restored: true })
  })

  it('mints a fresh id — NOT restored — when the pointer is unset', () => {
    // The first-ever boot of a profile. This session is real by construction,
    // so it must stay creatable at bind or an empty New Thread would no
    // longer survive a restart.
    expect(
      resolveBootSession({ storedSessionId: null, mintSessionId: mint }),
    ).toEqual({ sessionId: 'minted-id', restored: false, minted: true })
  })

  it('a host-supplied id wins over the pointer and is NOT restored', () => {
    // `?sessionId=` is a deliberate deep link from the host, not a stale
    // leftover, so it keeps today's create-on-bind behaviour.
    expect(
      resolveBootSession({
        initialSessionId: 'session-from-host',
        storedSessionId: 'session-from-last-run',
        mintSessionId: mint,
      }),
    ).toEqual({ sessionId: 'session-from-host', restored: false })
  })
})

describe('isRestoredSessionPointer', () => {
  it('is true only for the restored boot session itself', () => {
    const boot = { sessionId: 'session-restored', restored: true }

    expect(isRestoredSessionPointer(boot, 'session-restored')).toBe(true)
    // A New Thread minted later in the same document must NOT inherit the
    // flag — it has no record on disk yet either, and marking it would stop
    // the bind from ever making it durable.
    expect(isRestoredSessionPointer(boot, 'session-new-thread')).toBe(false)
  })

  it('is false for every session when the boot id was minted here', () => {
    const boot = { sessionId: 'session-minted', restored: false }

    expect(isRestoredSessionPointer(boot, 'session-minted')).toBe(false)
    expect(isRestoredSessionPointer(boot, 'session-other')).toBe(false)
  })
})

describe('a minted boot session takes the channel default type', () => {
  afterEach(() => __setTemplateChannelForTest(null))

  const initPayloadFor = (boot: BootSession, sessionId: string, known?: string) =>
    createShellCreateSessionInitPayload(
      id => ({ sessionId: id }) as AgentRuntimeWorkerInitPayload,
      { current: null },
      { current: null },
      { current: null },
      () => known,
      () => undefined,
      { current: null },
      boot,
    )(sessionId).templateType

  it('stable: a minted boot session opens as code; beta keeps the agent default', () => {
    const boot: BootSession = { sessionId: 'minted', restored: false, minted: true }
    __setTemplateChannelForTest('stable')
    expect(initPayloadFor(boot, 'minted')).toBe('code')
    __setTemplateChannelForTest('beta')
    expect(initPayloadFor(boot, 'minted')).toBeUndefined()
  })

  it('stable: a restored or host-named session, or any other id, is never retyped', () => {
    __setTemplateChannelForTest('stable')
    expect(initPayloadFor({ sessionId: 's', restored: true }, 's')).toBeUndefined()
    expect(initPayloadFor({ sessionId: 's', restored: false }, 's')).toBeUndefined()
    expect(initPayloadFor({ sessionId: 's', restored: false, minted: true }, 'other')).toBeUndefined()
    expect(initPayloadFor({ sessionId: 's', restored: false, minted: true }, 's', 'chat')).toBe('chat')
  })
})

describe('bootSessionTemplateType', () => {
  afterEach(() => __setTemplateChannelForTest(null))
  const minted: BootSession = { sessionId: 'b', restored: false, minted: true }

  it('a minted boot session takes the named type, else the channel default', () => {
    __setTemplateChannelForTest('stable')
    expect(bootSessionTemplateType(minted, 'b', undefined)).toBe('code')
    expect(bootSessionTemplateType(minted, 'b', 'chat')).toBe('chat')
    __setTemplateChannelForTest('beta')
    expect(bootSessionTemplateType(minted, 'b', undefined)).toBeUndefined()
  })

  it('never types a restored, host-named or other session', () => {
    __setTemplateChannelForTest('stable')
    expect(bootSessionTemplateType({ sessionId: 'b', restored: true }, 'b', undefined)).toBeUndefined()
    expect(bootSessionTemplateType({ sessionId: 'b', restored: false }, 'b', undefined)).toBeUndefined()
    expect(bootSessionTemplateType(minted, 'other', undefined)).toBeUndefined()
  })
})
