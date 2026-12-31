// @vitest-environment happy-dom
/**
 * A voice conversation across sessions (F-24): it goes on while another
 * session is on screen, sending and reading for its own session; the page has
 * one at a time; and the call bar names it, leads back to it, mutes it and
 * ends it.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react'

import { I18nProvider } from '../browser/webview/i18n'
import { RuntimeReadyContext } from '../browser/webview/RuntimeConnectionBanner'
import type { SpeechResultEvent } from '../browser/webview/remote/speechDictation'
import { SessionAreaVisibleContext } from '../browser/webview/sessionAreaVisibility'
import { renderShellSessionThread, type ShellSessionThreadInputs } from '../browser/webview/shellSessionThread'
import { MAX_MOUNTED_THREADS, nextMountedSessions } from '../browser/webview/useMountedSessions'
import { PlanPanelContext, type PlanPanelEntry } from '../components/assistant-ui/plan-panel-context'
import { RemoteClientPageContext } from '../components/assistant-ui/session-rail-context'
import { Composer } from '../components/assistant-ui/thread'
import { VoiceCallBar } from '../components/assistant-ui/voice-call-bar'
import { TooltipProvider } from '../components/ui/tooltip'

class FakeRecognition {
  static instances: FakeRecognition[] = []
  lang = ''
  continuous = false
  interimResults = false
  onresult: ((event: SpeechResultEvent) => void) | null = null
  onerror: ((event: { error?: string }) => void) | null = null
  onend: (() => void) | null = null
  onaudiostart: (() => void) | null = null
  onaudioend: (() => void) | null = null
  start = vi.fn()
  stop = vi.fn()
  abort = vi.fn()
  constructor() {
    FakeRecognition.instances.push(this)
  }
  say(text: string) {
    this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] })
  }
}

class FakeUtterance {
  onend: (() => void) | null = null
  constructor(readonly text: string) {}
}

const page = globalThis as unknown as { happyDOM: { setURL(url: string): void } }

function stubVoiceSupport() {
  page.happyDOM.setURL('http://127.0.0.1:47615/')
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition)
  vi.stubGlobal('speechSynthesis', { getVoices: () => [], speak: vi.fn(), cancel: vi.fn() })
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
}

const sentFrom = vi.fn((_sessionId: string, _message: AppendMessage) => {})
const opened = vi.fn((_sessionId: string) => {})
const TITLES: Record<string, string> = { a: 'Parser fix', b: 'Release notes' }

function Session({ id, shown, planPending }: { id: string; shown: boolean; planPending: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    convertMessage: m => m,
    isRunning: false,
    onNew: async message => sentFrom(id, message),
  })
  return createElement(
    'section',
    { 'data-testid': `session-${id}` },
    createElement(
      AssistantRuntimeProvider,
      { runtime },
      // As in the shell: each thread has its own tooltip provider, the bar none.
      createElement(
        PlanPanelContext.Provider,
        { value: { pending: planPending ? ({} as PlanPanelEntry) : null } },
        createElement(TooltipProvider, null, createElement(Composer, { sessionId: id, isForeground: shown })),
      ),
    ),
  )
}

const uncovered = vi.fn()

function Page({ active, sessions = ['a', 'b'], areaVisible = true, covered = false, planPending = false }: { active: string; sessions?: string[]; areaVisible?: boolean; covered?: boolean; planPending?: boolean }) {
  const tree = createElement(
    'div',
    null,
    createElement(VoiceCallBar, { titleOf: id => TITLES[id], isCovered: () => covered, onOpenSession: opened, onUncover: uncovered }),
    createElement(
      SessionAreaVisibleContext.Provider,
      { value: areaVisible },
      sessions.map(id => createElement(Session, { key: id, id, shown: id === active, planPending })),
    ),
  )
  return createElement(
    I18nProvider,
    { locale: 'en' as const },
    createElement(
      RuntimeReadyContext.Provider,
      { value: true },
      createElement(RemoteClientPageContext.Provider, { value: true }, tree),
    ),
  )
}

const inSession = (id: string) => within(screen.getByTestId(`session-${id}`))
const callButton = (id: string) => inSession(id).getByTestId('composer-voice-call')
const bar = () => screen.queryByTestId('voice-call-bar')
const mic = () => FakeRecognition.instances.at(-1)!

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  FakeRecognition.instances = []
  sentFrom.mockClear()
  opened.mockClear()
})

describe('a voice conversation while another session is on screen', () => {
  it('goes on, sends to its own session, and shows in the bar instead of its call view', async () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    expect(bar()).toBeNull()
    fireEvent.click(callButton('a'))
    act(() => mic().onaudiostart?.())
    expect(bar()).toBeNull()

    view.rerender(createElement(Page, { active: 'b' }))
    expect(mic().abort).not.toHaveBeenCalled()
    expect(screen.getByTestId('voice-call-bar-status').textContent).toBe('Listening')
    expect(screen.getByTestId('voice-call-bar-open').textContent).toBe('Parser fix')
    act(() => mic().say('run the tests send it'))
    await waitFor(() => expect(sentFrom).toHaveBeenCalledTimes(1))
    expect(sentFrom.mock.calls[0]![0]).toBe('a')

    fireEvent.click(screen.getByTestId('voice-call-bar-open'))
    expect(opened).toHaveBeenCalledWith('a')
    view.rerender(createElement(Page, { active: 'a' }))
    expect(bar()).toBeNull()
    expect(inSession('a').getByTestId('voice-call-panel')).not.toBeNull()
    expect(FakeRecognition.instances).toHaveLength(1)
  })

  it('leaves the other sessions no call and no dictation until it is ended from the bar', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'b' }))
    expect(callButton('b').getAttribute('aria-disabled')).toBe('true')
    expect(inSession('b').getByTestId('composer-dictation').hasAttribute('disabled')).toBe(true)
    fireEvent.click(callButton('b'))
    expect(FakeRecognition.instances).toHaveLength(1)
    expect(inSession('b').queryByTestId('voice-call-panel')).toBeNull()

    fireEvent.click(screen.getByTestId('voice-call-bar-end'))
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    expect(bar()).toBeNull()
    expect(callButton('b').getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(callButton('b'))
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(inSession('b').getByTestId('voice-call-panel')).not.toBeNull()
  })

  it('is muted and unmuted from the bar, and its own button agrees', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'b' }))
    fireEvent.click(screen.getByTestId('voice-call-bar-mute'))
    expect(screen.getByTestId('voice-call-bar-status').textContent).toBe('Microphone off')
    expect(inSession('a').getByTestId('voice-call-mute').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('voice-call-bar-mute'))
    expect(inSession('a').getByTestId('voice-call-mute').getAttribute('aria-pressed')).toBe('false')
    expect(FakeRecognition.instances).toHaveLength(2)
  })

  it('shows the bar over a screen that hides the session area, such as Settings', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'a', areaVisible: false }))
    expect(bar()).not.toBeNull()
  })

  it('shows the bar while a maximized pane covers the call view, and its arrow uncovers it', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'a', covered: true }))
    fireEvent.click(screen.getByTestId('voice-call-bar-open'))
    expect(uncovered).toHaveBeenCalledTimes(1)
    expect(opened).not.toHaveBeenCalled()
  })

  it('says in the bar that it failed, and holds nothing then', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'b' }))
    act(() => mic().onerror?.({ error: 'not-allowed' }))
    expect(screen.getByTestId('voice-call-bar-status').textContent).toBe('Conversation ended')
    expect(screen.queryByTestId('voice-call-bar-end')).toBeNull()
    fireEvent.click(callButton('b'))
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(bar()).toBeNull()
  })

  it('ends when a plan to answer takes the composer away', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'a', planPending: true }))
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    expect(inSession('a').queryByTestId('voice-call-panel')).toBeNull()
  })

  it('ends when its session goes away', () => {
    stubVoiceSupport()
    const view = render(createElement(Page, { active: 'a' }))
    fireEvent.click(callButton('a'))
    view.rerender(createElement(Page, { active: 'b', sessions: ['b'] }))
    expect(FakeRecognition.instances[0]!.abort).toHaveBeenCalled()
    expect(bar()).toBeNull()
    expect(callButton('b').getAttribute('aria-disabled')).toBeNull()
  })
})

describe('the sessions kept mounted', () => {
  const full = ['e', 'd', 'c', 'b', 'a']

  it('drops the oldest once there are too many', () => {
    expect(full).toHaveLength(MAX_MOUNTED_THREADS)
    expect(nextMountedSessions(full, 'f', null)).toEqual(['f', 'e', 'd', 'c', 'b'])
    expect(nextMountedSessions(full, 'c', null)).toEqual(['c', 'e', 'd', 'b', 'a'])
  })

  it('never drops the one a voice conversation runs in', () => {
    const once = nextMountedSessions(full, 'f', 'a')
    expect(once).toEqual(['f', 'e', 'd', 'c', 'a'])
    expect(nextMountedSessions(once, 'g', 'a')).toEqual(['g', 'f', 'e', 'd', 'a'])
  })
})

describe('where a hidden session sends', () => {
  function threadProps(sessionId: string, voiceCallSession: string | null): Record<string, unknown> {
    const inputs = {
      activeSessionId: 'viewed',
      voiceCallSession,
      sessionActionsFor: (id: string) => ({ submitComposerMessage: `to ${id}`, interrupt: `stop ${id}`, adoptDefaultSelection: `heal ${id}` }),
      handleAdoptDefaultSelection: 'heal the viewed session',
      handleUseDefaultModel: 'use the default in the viewed session',
      submitComposerMessage: 'to the viewed session',
      interrupt: 'stop the viewed session',
      sessionStates: new Map(),
      cliSessions: new Map(),
      shutdownSessionIds: new Set(),
      sessionDraftBySessionId: new Map(),
      getSessionMessageCallbacks: () => ({}),
      subAgentRowsForSession: () => [],
    } as unknown as ShellSessionThreadInputs
    const find = (node: ReactNode): ReactElement<Record<string, unknown>> | null => {
      if (Array.isArray(node)) return node.map(find).find(Boolean) ?? null
      if (!isValidElement<Record<string, unknown>>(node)) return null
      return 'submitComposerMessage' in node.props ? node : find(node.props.children as ReactNode)
    }
    return find(renderShellSessionThread(inputs, sessionId, false))!.props
  }

  it('the session of a voice conversation sends to and stops itself', () => {
    const props = threadProps('talking', 'talking')
    expect(props.submitComposerMessage).toBe('to talking')
    expect(props.interrupt).toBe('stop talking')
    expect(props.sendSessionId).toBe('talking')
    expect(props.onAdoptDefaultSelection).toBe('heal talking')
    expect(props.onUseDefaultModel).toBe('heal talking')
    // It is still a hidden thread.
    expect(props.activeSessionId).toBe('viewed')
  })

  it('the session on screen heals its model as before, talking or not', () => {
    expect(threadProps('viewed', 'viewed').onAdoptDefaultSelection).toBe('heal the viewed session')
    expect(threadProps('viewed', 'viewed').onUseDefaultModel).toBe('use the default in the viewed session')
    expect(threadProps('hidden', null).onUseDefaultModel).toBeUndefined()
  })

  it('any other hidden session still sends nothing of its own', () => {
    const props = threadProps('hidden', 'talking')
    expect(props.submitComposerMessage).toBe('to the viewed session')
    expect(props.sendSessionId).toBeUndefined()
  })
})
