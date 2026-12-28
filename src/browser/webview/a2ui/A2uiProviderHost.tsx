// Lazy host wrapping the conversation with the shared A2UI runtime: one per-session
// MessageProcessor, the transcript feeder, the action loop, the presentation context
// the streaming-block reader and the side pane portal. Loaded only when a
// conversation has an A2UI source.

import {
  Component,
  createContext,
  lazy,
  memo,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { A2uiSurface, type ReactCatalogComponent } from '@a2ui/react'
import { useComposerRuntime } from '@assistant-ui/react'
import { MessageProcessor, type ActionPayload } from '@a2ui/web_core/v1_0'
import { injectBasicCatalogStyles, setMarkdownRenderer } from '@a2ui/web_core/catalogs/basic/v1'
// The basic catalog's Icon relies on the Material Symbols font's ligatures;
// self-host it here (the lazy host) so the woff2 lands in the A2UI chunk.
import '@material-symbols/font-400/outlined.css'
// Maps the basic catalog's --a2ui-* variables onto the Velloc theme.
import './a2ui-surface.css'
import type { Message } from '../../../runtime/RuntimeTypes'
import { extractA2uiSources } from './surfaceStore'
import { A2UI_PROTOCOL_VERSION, commandsToA2uiMessages } from './toA2uiMessages'
import {
  createA2uiExpressCompiler,
  type A2uiExpressCompiler,
} from '../../../toolkit/builtin/a2ui/express/a2uiExpressCompiler'
import { setA2uiBlockError } from './a2uiBlockErrors'
import { createA2uiLiveBlocks, type A2uiLiveBlocks } from './a2uiLiveBlock'
import { A2uiLiveContext } from './a2uiLiveContext'
import { vellocCatalog, vellocCatalogPropNames } from './catalog/vellocCatalog'
import {
  A2uiPresentationProvider,
  useA2uiPresentation,
} from './A2uiPresentationContext'
import { useT } from '../i18n'
import { PANE_BODY } from '../panes/paneSurface'
import { getActionsSlot, getOwner, getSlot, setOwner, subscribeSlot } from './a2uiPaneBus'
import { AppSurfaceFeeder, appSurfaceIds } from './AppSurfaceFeeder'
import { A2uiPaneSkeleton } from './A2uiPaneSkeleton'
import type { AppBoard } from '../apps/appSurfaceView'
import { AppPaneActions, AppSurfaceBar } from '../apps/AppSurfaceBar'
import { APP_COMPOSE_EVENT, composeDraftOf, composeIntoSession, composeQuoteOf } from '../apps/appCompose'
import { createSurfacePressLine } from './surfacePressLine'
import { useComposerPassages } from '@/components/assistant-ui/composer-passages'

type SurfaceActionHandler = (action: ActionPayload) => void
type VellocProcessor = MessageProcessor<ReactCatalogComponent>

const ProcessorContext = createContext<VellocProcessor | null>(null)

// An app that names the studio catalog loads that catalog's engine only when its pane opens (F-1).
const LazyStudioAppSurface = lazy(() => import('./studio/StudioAppSurface'))

// An app drawn as one plugin page loads its frame code only when such a pane opens (F-42).
const LazyAppPageFrame = lazy(async () => {
  const m = await import('../apps/AppPageFrame')
  return { default: m.AppPageFrame }
})

// Text renders simple Markdown. Security: the renderer sanitises its HTML
// (DOMPurify); it loads as its own chunk on the first Text drawn.
setMarkdownRenderer((value, options) =>
  import('@a2ui/markdown-it').then(module => module.renderMarkdown(value, options)),
)

const ACTION_PROMPT_PREFIX =
  'The user acted on an A2UI surface you drew (for example, clicked a button). ' +
  'Answer by writing an <a2ui> block that targets the same surface — ' +
  'surface("<surfaceId>") — to change it in place (assign data with ' +
  '$/path = value, or redefine components), or reply briefly in chat if that ' +
  'fits better. Do not narrate this event. The action and the surface’s ' +
  'current data model:'

export function buildActionTurn(action: ActionPayload, dataModel: unknown): string {
  const payload: Record<string, unknown> = {
    surfaceId: action.surfaceId ?? null,
    action: action.name ?? 'unknown',
    sourceComponentId: action.sourceComponentId ?? null,
    context: action.context ?? null,
    dataModel: dataModel ?? {},
  }
  if (typeof action.userMessage === 'string' && action.userMessage) {
    payload.userMessage = action.userMessage
  }
  return `${ACTION_PROMPT_PREFIX}\n\n<a2ui_action>\n${JSON.stringify(payload)}\n</a2ui_action>`
}

class SurfaceErrorBoundary extends Component<
  { surfaceId: string; fallbackText: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  componentDidCatch(error: unknown): void {
    console.error('[a2ui] surface render error', this.props.surfaceId, error)
  }
  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs text-warning">
          {this.props.fallbackText}
        </div>
      )
    }
    return this.props.children
  }
}

/** Whether an A2UI message acts on `surfaceId`. */
function drawsSurface(message: unknown, surfaceId: string): boolean {
  return Object.values((message ?? {}) as Record<string, unknown>).some(
    value => (value as { surfaceId?: unknown } | null)?.surfaceId === surfaceId,
  )
}

/** An app's actions the plugin answers itself (F-40): the names, and the call that offers one to the app's module. */
export type LocalSurfaceActions = {
  names: readonly string[]
  /** Resolves true when the module handled the action. */
  run: (name: string, context: unknown) => Promise<boolean>
}

// Feeds new transcript sources (blocks and older tool calls) into the session's processor and installs the
// surface-action handler (which snapshots the live data model).
function A2uiFeeder({
  sessionId,
  messages,
  submitActionMessage,
  busy,
  actionHandlerRef,
  compiler,
  live,
  reservedIds,
  localActions,
  boardModel,
  onBoardTouched,
}: {
  sessionId: string
  compiler: A2uiExpressCompiler
  live: A2uiLiveBlocks
  /** An app session's own surfaces: chat may not draw them. */
  reservedIds: readonly string[]
  /** The app's local actions; undefined for a session that is not an app's, or an app with none. */
  localActions?: LocalSurfaceActions
  /** The data model of the app's surfaces when another engine than this processor draws them. */
  boardModel?: Record<string, unknown>
  onBoardTouched: () => void
  messages: readonly Message[]
  submitActionMessage?: (prompt: string) => Promise<boolean | void>
  busy: boolean
  actionHandlerRef: React.MutableRefObject<SurfaceActionHandler | null>
}) {
  const processor = useA2uiProcessor()
  const sources = useMemo(() => extractA2uiSources(messages), [messages])
  const state = useMemo(() => compiler.stateFor(processor), [compiler, processor])
  const composer = useComposerRuntime({ optional: true })
  const passageStore = useComposerPassages()?.store ?? null
  const processedRef = useRef(0)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const deliverRef = useRef<(action: ActionPayload) => Promise<unknown> | void>(() => undefined)
  const [pressLine] = useState(() => createSurfacePressLine<ActionPayload>(action => deliverRef.current(action)))

  // Feed only NEW sources each time, one at a time, so one bad source cannot
  // abort the rest. A block compiled here that fails leaves the renderer as it
  // was; a streamed update block that fails keeps the statements read before
  // the error.
  useEffect(() => {
    if (sources.length <= processedRef.current) return
    const fresh = sources.slice(processedRef.current)
    processedRef.current = sources.length
    for (const source of fresh) {
      if (source.kind === 'block') {
        const { key, body, targets } = source.block
        const reserved = targets.find(id => reservedIds.includes(id))
        if (reserved !== undefined) {
          // The app's surfaces come from its build: whatever streamed is undone.
          live.finish(key, targets[0] ?? reserved, body)
          onBoardTouched()
          continue
        }
        // A block that streamed is already drawn; the stored copy completes it.
        const streamed = targets[0] ? live.finish(key, targets[0], body) : { kind: 'not-streamed' as const }
        if (streamed.kind === 'drawn') {
          setA2uiBlockError(key, null)
          continue
        }
        if (streamed.kind === 'failed' && streamed.created && targets[0]) {
          // Compile it as if it had not streamed, so the error is the block's own.
          processor.processMessages({ version: A2UI_PROTOCOL_VERSION, deleteSurface: { surfaceId: targets[0] } } as never)
        }
        const result = compiler.compile(body, state)
        setA2uiBlockError(key, result.ok ? null : result.message)
        if (!result.ok) console.warn('[a2ui] block rejected', result.message)
        continue
      }
      for (const message of commandsToA2uiMessages([source.command], vellocCatalog.id, vellocCatalogPropNames)) {
        const id = (message as { createSurface?: { surfaceId?: unknown } }).createSurface?.surfaceId
        if (typeof id === 'string' && processor.getSurface(id)) continue
        if (reservedIds.some(reservedId => drawsSurface(message, reservedId))) continue
        try {
          processor.processMessages(message as Parameters<VellocProcessor['processMessages']>[0])
        } catch (error) {
          console.error('[a2ui] message rejected', error)
        }
      }
    }
  }, [sources, processor, compiler, state, live, reservedIds, onBoardTouched])

  // Forward surface actions to the model as a hidden isMeta turn (gated while a
  // turn is in flight — one action per turn). An action on one of the app's own
  // surfaces that the manifest names local is offered to the app's background
  // module first; the model gets it only when the module did not take it. While
  // the module has one in hand, later presses wait in line and go in the order
  // they were made; a turn that starts discards the ones still waiting. `compose`
  // on one of the app's own surfaces only fills the composer, even while a turn runs.
  useEffect(() => {
    deliverRef.current = (action: ActionPayload) => {
      if (!submitActionMessage || busyRef.current) return
      const ownModel = boardModel && reservedIds.includes(action.surfaceId) ? boardModel : undefined
      const dataModel = ownModel ?? processor.getSurface(action.surfaceId)?.dataModel.get('/') ?? {}
      const turn = buildActionTurn(action, dataModel)
      const toModel = () => {
        if (busyRef.current) return
        pressLine.clear()
        void submitActionMessage(turn)
      }
      const name = action.name
      if (localActions && typeof name === 'string' && localActions.names.includes(name) && reservedIds.includes(action.surfaceId)) {
        return localActions.run(name, action.context ?? null).then(
          handled => {
            if (!handled) toModel()
          },
          () => toModel(),
        )
      }
      toModel()
    }
    actionHandlerRef.current = (action: ActionPayload) => {
      try {
        if (!submitActionMessage) return
        if (typeof action.surfaceId !== 'string') return
        if (action.name === APP_COMPOSE_EVENT && reservedIds.includes(action.surfaceId)) {
          const draft = composeDraftOf(action.context)
          const quote = composeQuoteOf(action.context)
          if ((draft !== null || quote !== null) && composer) {
            composeIntoSession(sessionId, draft ?? '', text => {
              passageStore?.replace(quote !== null ? [quote] : [])
              composer.setText(text)
            })
          }
          return
        }
        if (busyRef.current) return
        pressLine.press(action)
      } catch (error) {
        console.error('[a2ui] failed to forward surface action', error)
      }
    }
    return () => {
      actionHandlerRef.current = null
    }
  }, [processor, submitActionMessage, actionHandlerRef, localActions, boardModel, reservedIds, composer, passageStore, sessionId, pressLine])

  useEffect(() => () => pressLine.clear(), [pressLine])

  return null
}

// The selected surface, portalled into the side pane's slot while the slot
// belongs to this session (F-1). The portal keeps the surface inside this
// session's providers, so its data model and actions stay where they are.
function A2uiPanePortal({
  sessionId,
  board,
  onSurfaceAction,
}: {
  sessionId: string
  board: AppBoard | undefined
  /** A press on a surface this processor does not draw. */
  onSurfaceAction: SurfaceActionHandler
}) {
  const slot = useSyncExternalStore(subscribeSlot, getSlot, () => null)
  const actionsSlot = useSyncExternalStore(subscribeSlot, getActionsSlot, () => null)
  const { paneSurfaceIds, selectedSurfaceId, openSurface, busy } =
    useA2uiPresentation()
  const t = useT()
  const shown = slot !== null && slot.sessionId === sessionId ? slot.element : null

  // An app with no surface yet still shows Reload in the header and why it did not build.
  const appIds = appSurfaceIds(board?.state)
  const showsBar = board !== undefined && (selectedSurfaceId === null || appIds.includes(selectedSurfaceId))
  const studioBoard = board?.state?.catalog === 'studio' && selectedSurfaceId !== null && appIds.includes(selectedSurfaceId) ? board.state : null
  const filled = shown !== null && (selectedSurfaceId !== null || board !== undefined)
  useEffect(() => {
    if (!filled) return
    setOwner(sessionId)
    return () => {
      if (getOwner() === sessionId) setOwner(null)
    }
  }, [filled, sessionId])

  if (!shown || (!selectedSurfaceId && !board)) return null
  if (board?.readPage) {
    return createPortal(
      <div data-slot="a2ui-pane-content" className={PANE_BODY}>
        <Suspense fallback={<A2uiPaneSkeleton />}>
          <LazyAppPageFrame readPage={board.readPage} />
        </Suspense>
      </div>,
      shown,
    )
  }
  const reload =
    showsBar && board && actionsSlot ? createPortal(<AppPaneActions board={board} busy={busy} sessionId={sessionId} />, actionsSlot) : null
  if (board && board.state === null && !selectedSurfaceId) {
    return (
      <>
        {reload}
        {createPortal(
          <div data-slot="a2ui-pane-content" className={`relative ${PANE_BODY}`}>
            <A2uiPaneSkeleton />
          </div>,
          shown,
        )}
      </>
    )
  }
  const body = createPortal(
    <div data-slot="a2ui-pane-content" className={PANE_BODY}>
      {paneSurfaceIds.length > 1 && (
        <div
          role="tablist"
          aria-label={t('a2ui.surfaceTabs')}
          className="flex shrink-0 gap-1 overflow-x-auto border-b px-2 py-1"
        >
          {paneSurfaceIds.map(id => (
            <button
              key={id}
              type="button"
              role="tab"
              data-slot="a2ui-pane-tab"
              data-surface-id={id}
              aria-selected={id === selectedSurfaceId}
              onClick={() => openSurface(id)}
              className={
                'max-w-48 shrink-0 truncate rounded-md px-2 py-1 text-xs ' +
                (id === selectedSurfaceId
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:bg-highlight-60 hover:text-foreground')
              }
            >
              {id}
            </button>
          ))}
        </div>
      )}
      <div
        data-slot="a2ui-surface"
        data-surface-id={selectedSurfaceId ?? undefined}
        aria-busy={busy || undefined}
        className={
          'min-h-0 flex-1 overflow-auto p-3 transition-opacity' +
          (busy ? ' pointer-events-none select-none opacity-60' : '')
        }
      >
        {showsBar && board ? <AppSurfaceBar board={board} /> : null}
        {selectedSurfaceId ? (
          <SurfaceErrorBoundary
            key={selectedSurfaceId}
            surfaceId={selectedSurfaceId}
            fallbackText={t('a2ui.renderFailed')}
          >
            {studioBoard ? (
              <Suspense fallback={null}>
                <LazyStudioAppSurface
                  board={studioBoard}
                  surfaceId={selectedSurfaceId}
                  onEvent={event =>
                    onSurfaceAction({
                      surfaceId: event.surfaceId,
                      name: event.name,
                      sourceComponentId: event.componentId,
                      context: event.context,
                    } as ActionPayload)
                  }
                />
              </Suspense>
            ) : (
              <SelectedSurface surfaceId={selectedSurfaceId} />
            )}
          </SurfaceErrorBoundary>
        ) : null}
      </div>
    </div>,
    shown,
  )
  return (
    <>
      {body}
      {reload}
    </>
  )
}

function useA2uiProcessor(): VellocProcessor {
  const processor = useContext(ProcessorContext)
  if (!processor) throw new Error('useA2uiProcessor must be used within A2uiProviderHost')
  return processor
}

// The surface model of `surfaceId`, kept current across create and delete.
function SelectedSurface({ surfaceId }: { surfaceId: string }) {
  const processor = useA2uiProcessor()
  const [, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion(v => v + 1)
    const created = processor.onSurfaceCreated(bump)
    const deleted = processor.onSurfaceDeleted(bump)
    return () => {
      created.unsubscribe()
      deleted.unsubscribe()
    }
  }, [processor])
  const surface = processor.getSurface(surfaceId)
  return surface ? <A2uiSurface key={surfaceId} surface={surface} /> : null
}

export const A2uiProviderHost = memo(function A2uiProviderHost({
  sessionId,
  messages,
  submitActionMessage,
  busy,
  appBoard,
  children,
}: {
  sessionId: string
  messages: readonly Message[]
  submitActionMessage?: (prompt: string) => Promise<boolean | void>
  busy: boolean
  /** An app session's surfaces (F-40); undefined for any other session. */
  appBoard?: AppBoard
  children: ReactNode
}) {
  // The processor's action listener is fixed at construction; the feeder
  // installs the real handler into this ref.
  const actionHandlerRef = useRef<SurfaceActionHandler | null>(null)
  const [processor] = useState<VellocProcessor>(
    () =>
      new MessageProcessor<ReactCatalogComponent>([vellocCatalog], action => {
        actionHandlerRef.current?.(action)
      }),
  )
  const [compiler] = useState(() => createA2uiExpressCompiler(vellocCatalog))
  const [live] = useState(() => {
    const state = compiler.stateFor(processor)
    return createA2uiLiveBlocks(() => compiler.stream(state))
  })
  const [boardEpoch, onBoardTouched] = useReducer((n: number) => n + 1, 0)
  const isApp = appBoard !== undefined
  const appState = appBoard?.state ?? null
  const reservedIds = useMemo(() => appSurfaceIds(appState), [appState])
  // A studio app's surfaces are drawn by that catalog's engine, from the board itself.
  const studio = appState?.catalog === 'studio'
  const boardData = appState?.data
  const boardText = appState?.text
  const boardModel = useMemo<Record<string, unknown> | undefined>(
    () => (studio ? { ...(boardData !== undefined ? { data: boardData } : {}), ...(boardText ? { text: boardText } : {}) } : undefined),
    [studio, boardData, boardText],
  )
  const [onSurfaceAction] = useState<SurfaceActionHandler>(() => (action: ActionPayload) => actionHandlerRef.current?.(action))
  const act = appBoard?.act
  const localNames = appState?.localActions
  const localActions = useMemo<LocalSurfaceActions | undefined>(() => {
    if (!act || !localNames || localNames.length === 0) return undefined
    return { names: localNames, run: async (name, context) => (await act(name, context))?.handled === true }
  }, [act, localNames])
  useEffect(() => {
    injectBasicCatalogStyles()
    return () => processor.dispose()
  }, [processor])

  return (
    <ProcessorContext.Provider value={processor}>
      <A2uiLiveContext.Provider value={live}>
      <A2uiPresentationProvider sessionId={sessionId} messages={messages} busy={busy} live={live} boardKey={appState?.surface?.hash} boardIds={reservedIds}>
        {isApp && !studio ? <AppSurfaceFeeder board={appState} processor={processor} compiler={compiler} epoch={boardEpoch} /> : null}
        <A2uiFeeder
          sessionId={sessionId}
          compiler={compiler}
          live={live}
          reservedIds={reservedIds}
          localActions={localActions}
          boardModel={boardModel}
          onBoardTouched={onBoardTouched}
          messages={messages}
          submitActionMessage={submitActionMessage}
          busy={busy}
          actionHandlerRef={actionHandlerRef}
        />
        {children}
        <A2uiPanePortal sessionId={sessionId} board={appBoard} onSurfaceAction={onSurfaceAction} />
      </A2uiPresentationProvider>
      </A2uiLiveContext.Provider>
    </ProcessorContext.Provider>
  )
})

export default A2uiProviderHost
