/**
 * One xterm.js emulator bound to one `terminal/<id>` topic (F-31): the
 * snapshot replays the screen (answers to queries in it are not sent),
 * deltas stream output, keystrokes go back as `terminal.write`; while the
 * console is sized for this view its host's size drives `terminal.resize`
 * and it answers queries. The find bar is Ctrl+Shift+F. Out of sight the
 * emulator is released, rebuilt when shown. Lazy: it carries xterm.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react'
import { ChevronDownIcon, ChevronUpIcon, XIcon } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'

import { Button } from '@/components/ui/button'
import type { RuntimeConnection } from '@/browser/runtimeClient/RuntimeConnection'
import { topic } from '@/browser/runtimeProtocol'
import { TERMINAL_CAPABILITY, isTerminalSize } from '@/terminal/protocol'
import { writeClipboard } from '@/utils/clipboard'

import { useT } from '../i18n'
import { FitScheduler } from './terminalFit'
import { terminalKeyDecision } from './terminalKeys'
import type { TerminalPrefs } from './terminalPrefs'
import { registerTerminalProbe } from './terminalProbe'
import { hasScrollback } from './terminalScrollback'
import { takesFocusOnWheel } from './wheelFocus'
import { measureViewSight, ViewRetention } from './terminalRetention'
import {
  answerQueriesUnless,
  applyTerminalTopicEvent,
  ConsoleSizer,
  InputBatcher,
  ReplayGate,
  type MirroredTerminal,
} from './xtermBinding'
import {
  buildTerminalTheme,
  documentScheme,
  resolveCssToken,
  resolveMonoFont,
  watchDocumentTheme,
} from './xtermTheme'

export type XtermHostProps = {
  terminalId: string
  connection: RuntimeConnection
  prefs: TerminalPrefs
  /** Take keyboard focus once the emulator is open. */
  autoFocus?: boolean
  /** A wheel turned over the emulator focuses it first (`takesFocusOnWheel`). */
  focusOnWheel?: boolean
  /** A web link clicked in the output. */
  openLink: (url: string) => void
}

const FIT_DEBOUNCE_MS = 100
const FONT_SIZE_PX = 13

/**
 * The view's box, holding the emulator while it is live. Its box is what is
 * measured, so a released view still learns when it is shown again.
 */
export function XtermHost(props: XtermHostProps): ReactElement {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const retentionRef = useRef<ViewRetention | null>(null)
  const [live, setLive] = useState(true)
  const builtRef = useRef(false)
  const autoFocus = props.autoFocus && !builtRef.current
  if (live) builtRef.current = true

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const retention = new ViewRetention({ onChange: setLive })
    retentionRef.current = retention
    const check = (): void => retention.update(measureViewSight(box))
    check()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null
    observer?.observe(box)
    document.addEventListener('visibilitychange', check)
    return () => {
      document.removeEventListener('visibilitychange', check)
      observer?.disconnect()
      retention.dispose()
      retentionRef.current = null
    }
  }, [])

  // The observer does not deliver in a covered window; a render does happen.
  useLayoutEffect(() => {
    const box = boxRef.current
    if (box) retentionRef.current?.update(measureViewSight(box))
  })

  return (
    <div
      ref={boxRef}
      className="relative flex min-h-0 flex-1 flex-col"
      data-testid={`terminal-host-${props.terminalId}`}
      data-terminal-view={live ? 'live' : 'released'}
      data-view-focus="terminal"
    >
      {live ? <XtermView {...props} autoFocus={autoFocus} /> : <div className="min-h-0 flex-1 bg-card" />}
    </div>
  )
}

/**
 * Security: input is sent only to the terminal id this host was given, and
 * only through the runtime's `terminal.write` action.
 */
function XtermView({ terminalId, connection, prefs, autoFocus, focusOnWheel, openLink }: XtermHostProps): ReactElement {
  const t = useT()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const fitterRef = useRef<FitScheduler | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const openLinkRef = useRef(openLink)
  openLinkRef.current = openLink
  const focusOnWheelRef = useRef(focusOnWheel)
  focusOnWheelRef.current = focusOnWheel
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs

  const openFind = useCallback(() => {
    setFindOpen(true)
    queueMicrotask(() => findInputRef.current?.focus())
  }, [])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setQuery('')
    searchRef.current?.clearDecorations()
    termRef.current?.focus()
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      allowProposedApi: true,
      cursorStyle: prefsRef.current.cursorStyle,
      cursorBlink: prefsRef.current.cursorBlink,
      scrollback: prefsRef.current.scrollbackLines,
      fontFamily: resolveMonoFont(),
      fontSize: FONT_SIZE_PX,
      theme: buildTerminalTheme(documentScheme(), resolveCssToken),
    })
    termRef.current = term
    const fitAddon = new FitAddon()
    const searchAddon = new SearchAddon()
    searchRef.current = searchAddon
    term.loadAddon(new Unicode11Addon())
    term.loadAddon(fitAddon)
    term.loadAddon(searchAddon)
    term.loadAddon(new WebLinksAddon((_event, uri) => openLinkRef.current(uri)))
    term.unicode.activeVersion = '11'
    term.open(host)
    // WebGL when the platform gives us a context; the DOM renderer otherwise
    // and after a context loss.
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    } catch {
      // No WebGL: the DOM renderer draws.
    }

    const request = (act: string, payload: unknown): void => {
      void connection.request(`${TERMINAL_CAPABILITY}.${act}`, payload).catch(() => {
        // The terminal may have gone; the topic's state delta says so.
      })
    }
    const input = new InputBatcher(data => request('write', { id: terminalId, data }))
    const replay = new ReplayGate()
    let mirror: MirroredTerminal | null = null

    const sizer = new ConsoleSizer({
      fitOwn: () => {
        const dims = fitAddon.proposeDimensions()
        // A hidden host measures 0×0 (NaN): nothing to apply, nothing to ask for.
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return null
        if (dims.cols < 2 || dims.rows < 1) return null
        if (dims.cols !== term.cols || dims.rows !== term.rows) term.resize(dims.cols, dims.rows)
        return isTerminalSize(term.cols, term.rows) ? { cols: term.cols, rows: term.rows } : null
      },
      show: size => {
        if (!isTerminalSize(size.cols, size.rows)) return
        if (size.cols !== term.cols || size.rows !== term.rows) term.resize(size.cols, size.rows)
      },
      // A failure: the link is down, or the terminal has gone and the topic's state delta says so.
      ask: size => connection.request(`${TERMINAL_CAPABILITY}.resize`, { id: terminalId, ...size }),
    })
    const fitter = new FitScheduler({
      measure: () => ({ width: host.clientWidth, height: host.clientHeight }),
      fit: () => sizer.fit(),
      debounceMs: FIT_DEBOUNCE_MS,
    })
    fitterRef.current = fitter
    // With several views on the terminal, the one the console is sized for answers its queries.
    const answerQueries = answerQueriesUnless(term.parser, () => sizer.displaced)
    // The person using this page (a key, a pointer press or a paste anywhere in it) sizes the
    // console for this view again: another device that showed the terminal may be gone by now.
    const acted = (): void => sizer.acted()
    const page = host.ownerDocument
    const ACTED_EVENTS = ['keydown', 'pointerdown', 'paste'] as const
    for (const type of ACTED_EVENTS) page.addEventListener(type, acted, { capture: true })

    const unsubscribe = connection.subscribe(topic.terminal(terminalId), event => {
      const next = applyTerminalTopicEvent(term, mirror, event, replay)
      // The console's size, from a snapshot or a change of it: this view's own, or another view's to show.
      if (next && (event.form === 'snapshot' || (event.type === 'resize' && next !== mirror))) sizer.consoleAt(next)
      mirror = next
    })

    const dataDisposable = term.onData(data => {
      if (replay.admits(data)) input.push(data)
    })
    // Keeps the scrollbar shown while there are lines above the screen.
    const markScrollback = (): void => {
      if (hasScrollback(term.buffer.active, term.rows)) host.dataset.scrollback = ''
      else delete host.dataset.scrollback
    }
    const scrollbackDisposables = [
      term.onScroll(markScrollback),
      term.onWriteParsed(markScrollback),
      term.onResize(markScrollback),
      term.buffer.onBufferChange(markScrollback),
    ]
    markScrollback()
    const selectionDisposable = term.onSelectionChange(() => {
      if (prefsRef.current.copyOnSelect && term.hasSelection()) {
        void writeClipboard(term.getSelection())
      }
    })
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true
      switch (terminalKeyDecision(event, { hasSelection: term.hasSelection() })) {
        case 'app':
          return false
        case 'copy':
          if (term.hasSelection()) {
            void writeClipboard(term.getSelection())
            term.clearSelection()
          }
          event.preventDefault()
          return false
        case 'paste':
          // The browser's own paste reaches the emulator's paste handler and
          // needs no clipboard-read permission, which the guest is not given.
          return false
        case 'search':
          event.preventDefault()
          openFind()
          return false
        case 'shell':
          return true
      }
    })

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitter.observed()) : null
    observer?.observe(host)
    // Capture phase: focus lands before the emulator turns the wheel into input.
    const onWheel = (): void => {
      if (focusOnWheelRef.current && takesFocusOnWheel(document.activeElement, host)) term.focus()
    }
    host.addEventListener('wheel', onWheel, { capture: true, passive: true })
    const releaseTheme = watchDocumentTheme(theme => {
      term.options.theme = theme
    })

    fitter.fitNow()
    if (autoFocus) term.focus()
    const releaseProbe = registerTerminalProbe(terminalId, {
      lines: () => {
        const buffer = term.buffer.active
        const lines: string[] = []
        for (let i = 0; i < buffer.length; i++) {
          lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
        }
        while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
        return lines
      },
      cols: () => term.cols,
      rows: () => term.rows,
      input: data => term.input(data, true),
    })

    return () => {
      sizer.dispose()
      releaseProbe()
      fitterRef.current = null
      fitter.dispose()
      observer?.disconnect()
      host.removeEventListener('wheel', onWheel, { capture: true })
      for (const type of ACTED_EVENTS) page.removeEventListener(type, acted, { capture: true })
      answerQueries()
      releaseTheme()
      unsubscribe()
      dataDisposable.dispose()
      for (const disposable of scrollbackDisposables) disposable.dispose()
      delete host.dataset.scrollback
      selectionDisposable.dispose()
      input.dispose()
      searchRef.current = null
      termRef.current = null
      term.dispose()
    }
    // The emulator is rebuilt for another terminal or connection only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId, connection])

  // The observer reports a new box only when the window renders, and a
  // covered window does not; a render of this host still happens, so the
  // box is checked here against the last one fitted.
  useLayoutEffect(() => {
    fitterRef.current?.rendered()
  })

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.cursorStyle = prefs.cursorStyle
    term.options.cursorBlink = prefs.cursorBlink
    term.options.scrollback = prefs.scrollbackLines
  }, [prefs.cursorStyle, prefs.cursorBlink, prefs.scrollbackLines])

  useEffect(() => {
    if (!findOpen) return
    const search = searchRef.current
    if (!search) return
    if (query) search.findNext(query, { incremental: true })
    else search.clearDecorations()
  }, [findOpen, query])

  const onFindKey = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeFind()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (!query) return
      if (event.shiftKey) searchRef.current?.findPrevious(query)
      else searchRef.current?.findNext(query)
    }
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {findOpen ? (
        <div
          data-testid="terminal-find"
          className="absolute end-3 top-2 z-10 flex items-center gap-1 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <input
            ref={findInputRef}
            data-testid="terminal-find-input"
            className="h-7 w-44 rounded-sm bg-transparent px-2 text-body outline-none"
            placeholder={t('terminal.findPlaceholder')}
            aria-label={t('terminal.find')}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={onFindKey}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('terminal.findPrevious')}
            onClick={() => query && searchRef.current?.findPrevious(query)}
          >
            <ChevronUpIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('terminal.findNext')}
            onClick={() => query && searchRef.current?.findNext(query)}
          >
            <ChevronDownIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-testid="terminal-find-close"
            aria-label={t('terminal.findClose')}
            onClick={closeFind}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ) : null}
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden bg-card ps-2 pt-1" />
    </div>
  )
}

export default XtermHost
