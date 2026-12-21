/**
 * The `browserView` capability (F-24): pictures of a session's tabs in this Nexus window for a
 * paired device. A stream sends JPEG frames as `onFrame` until `stop`, the tab closing or the debug
 * session ending (`onEnded`); unacknowledged frames hold back the next ones. A stream belongs to the
 * connection that started it, sends no input and changes nothing the desktop shows. An older host
 * does not advertise it.
 */

/** One session tab in this Nexus window, in strip order. */
export type BridgeBrowserViewTab = {
  id: number
  title: string
  url: string
  active: boolean
}

export type BridgeBrowserViewOnFramePayload = {
  streamId: number
  tabId: number
  /** Counts the stream's frames from 1; `ackFrame` names it. */
  seq: number
  mime: 'image/jpeg'
  /** Base64 of the JPEG bytes. */
  data: string
  /** The page's CSS viewport the frame shows; 0 when the page did not say. */
  width: number
  height: number
}

export type BridgeBrowserViewOnEndedPayload = {
  streamId: number
  reason: 'tab_closed' | 'detached'
}

export type BrowserViewBridgeActionMap = {
  listTabs: { payload: { sessionId: string }; result: { tabs: BridgeBrowserViewTab[] } }
  start: {
    payload: {
      sessionId: string
      tabId: number
      /** Clamped to 160-1920; absent 1280 x 800. */
      maxWidth?: number
      maxHeight?: number
      /** JPEG quality, clamped to 20-90; absent 60. */
      quality?: number
    }
    result: { streamId: number }
  }
  stop: { payload: { streamId: number }; result: { ok: boolean } }
  /** Acknowledges every frame up to `seq`; `ok` is false for one already acknowledged or not yet sent. */
  ackFrame: { payload: { streamId: number; seq: number }; result: { ok: boolean } }
  /** Host-pushed EVENTS (never requested). */
  onFrame: { payload: BridgeBrowserViewOnFramePayload; result: never }
  onEnded: { payload: BridgeBrowserViewOnEndedPayload; result: never }
}
