import { describe, expect, it } from 'vitest'
import type { BrowserRuntimeClientState } from '../browser/webview/BrowserRuntimeClient'
import { convertBrowserRuntimeStateToThreadMessages } from '../browser/webview/assistantUiAdapter'
import { nextOptimisticImages } from '../browser/webview/optimisticImages'
describe('optimistic image bubble', () => {
  const base = {
    status: 'submitting',
    snapshot: null,
    transcriptMessages: [],
    liveEvents: [],
    lastError: null,
  } as const
  const url = 'data:image/png;base64,AQID'

  it('shows the thumbnail above the text before the persisted row arrives', () => {
    const state = {
      ...base,
      pendingPrompt: 'what is this?',
      pendingPromptId: 'p-1',
      optimisticImages: { 'p-1': { urls: [url], label: null } },
    } as unknown as BrowserRuntimeClientState
    const [message] = convertBrowserRuntimeStateToThreadMessages(state)
    expect(message).toMatchObject({
      id: 'p-1',
      role: 'user',
      content: [
        { type: 'image', image: url },
        { type: 'text', text: 'what is this?' },
      ],
    })
  })

  it('shows only the thumbnail for an image-only send, not the file name', () => {
    const state = {
      ...base,
      pendingPrompt: 'image.png',
      pendingPromptId: 'p-2',
      optimisticImages: { 'p-2': { urls: [url], label: 'image.png' } },
    } as unknown as BrowserRuntimeClientState
    const [message] = convertBrowserRuntimeStateToThreadMessages(state)
    expect(message?.content).toEqual([{ type: 'image', image: url }])
  })

  it('keeps merged text when the bubble no longer shows only the label', () => {
    const state = {
      ...base,
      pendingPrompt: 'image.png, and explain it',
      pendingPromptId: 'p-3',
      optimisticImages: { 'p-3': { urls: [url], label: 'image.png' } },
    } as unknown as BrowserRuntimeClientState
    const [message] = convertBrowserRuntimeStateToThreadMessages(state)
    expect(message?.content).toEqual([
      { type: 'image', image: url },
      { type: 'text', text: 'image.png, and explain it' },
    ])
  })
})

describe('nextOptimisticImages', () => {
  const prompt = [{ type: 'image', image: 'AQID', mimeType: 'image/png' }] as never
  const idle = { pendingPromptId: null, preSplitPromptId: null, injectBubbles: [] }

  it('adds the images of a send under its uuid', () => {
    const next = nextOptimisticImages(idle as never, prompt, 'u-1', 'a.png')
    expect(next).toEqual({ 'u-1': { urls: ['data:image/png;base64,AQID'], label: 'a.png' } })
  })

  it('drops entries no bubble shows on a text send', () => {
    const state = {
      ...idle,
      pendingPromptId: 'shown',
      optimisticImages: {
        shown: { urls: ['x'], label: null },
        gone: { urls: ['y'], label: null },
      },
    }
    expect(nextOptimisticImages(state as never, 'hello', 'u-2', null)).toEqual({
      shown: { urls: ['x'], label: null },
    })
  })

  it('leaves the state alone when there is nothing to keep or add', () => {
    expect(nextOptimisticImages(idle as never, 'hello', 'u-3', null)).toBeNull()
  })
})
