/**
 * `plugin.register`, `engine.create`, and the nouns plugins add to `$`
 * (F-25): the table each `$` call is held to, the nouns withheld from it,
 * and a plugin noun served by the seat that provides it.
 */

import { ModSessionLifecycle } from './ModSessionLifecycle'
import { errorMessage } from './chainRules'
import { isOpResult, isRecord } from './modNounKit'
import { implementedNouns } from './modNouns'
import { EMPTY_USES, declaredUsesOf, pluginNounCalls } from './modScan'
import { isEngineTable, type EngineTable } from './modEngineTable'
import { pluginRootOf, type Seat } from './modSeat'
import type { ModState } from './modRuntimeContract'
import type { ModCall } from './ModInstance'
import type { TraceEntry } from './modTypes'
import { refusedStream, type DispatchedStream } from './streamChain'
import { streamWithResult } from './modHeardStreams'

export abstract class ModPluginNouns extends ModSessionLifecycle {
  protected abstract readonly seats: Seat[]
  protected abstract readonly states: Map<Seat, ModState>
  protected abstract note(seat: Seat, state: Omit<ModState, 'plugin' | 'path' | 'generation'>): void
  protected abstract forgetTools(plugin: string): void
  /** The nouns plugins' `engine.create` steps added to `$`: each
   *  served by the seat that provides it. */
  protected readonly pluginNouns = new Map<string, PluginNounEntry>()
  /** The nouns a step withheld from `$`, by the plugin that did: "the host
   *  refuses an op on one". */
  protected readonly withheld = new Map<string, string>()
  /** The `engine.create` steps that failed in the fold under way, by link. */
  protected readonly createFailures = new Set<string>()

  /** The `$` calls the plugins' nouns raise, as events (`voice.say`). */
  protected pluginNounEvents(): string[] {
    return [...this.pluginNouns].flatMap(([noun, entry]) => entry.methods.map(method => `${noun}.${method}`))
  }

  /**
   * `plugin.register` for a seat whose module has run `register` but whose
   * hooks have not joined: "`{ allow: true }` from core, or `{ refuse:
   * reason }`". Resolves to the refusal line, naming who refused, or null.
   * A hook that fails is skipped; a dispatch that fails admits (a broken
   * judge never blocks).
   */
  protected async pluginRegister(seat: Seat): Promise<string | null> {
    if (!this.dispatcher.hasHooksFor('plugin.register')) return null
    const { ref } = seat
    const e = {
      name: ref.plugin,
      tier: ref.tier ?? 'user',
      root: ref.root ?? pluginRootOf(ref.path),
      ...(ref.version !== undefined ? { version: ref.version } : {}),
      provenance: ref.provenance ?? `${ref.plugin}@inline`,
      uses: declaredUsesOf(seat.uses ?? EMPTY_USES),
    }
    let entries: readonly TraceEntry[] = []
    try {
      const result = (await this.dispatcher.dispatch('plugin.register', e, () => ({ allow: true }), {
        accepts: isPluginRegisterResult,
        refusal: reason => ({ refuse: reason }),
        // A restarting seat (this one's own previous generation included) is
        // not among the plugins admitted before it: it does not judge.
        passStandIns: true,
        trace: trace => {
          entries = trace
        },
      })) as { allow?: true; refuse?: string }
      if (typeof result.refuse !== 'string') return null
      const reason = result.refuse
      // Who refused: the deepest hook whose own answer carries this reason;
      // failing that, the outermost that answered.
      const answered = entries.filter(entry => entry.outcome === 'returned' && entry.plugin !== 'engine')
      const refuser =
        [...answered].reverse().find(entry => isRecord(entry.returned) && entry.returned.refuse === reason) ??
        answered[0]
      return `${refuser?.plugin ?? 'a plugin'} refused it at plugin.register — ${reason}`
    } catch (error) {
      this.options.report(`mods: plugin.register failed: ${errorMessage(error)}; ${ref.plugin} loads`)
      return null
    }
  }

  /** The table `$` is built from as it stands: the engine's nouns less the
   *  withheld, and every plugin noun but those of `folding`. */
  private engineTable(folding: readonly Seat[]): EngineTable {
    const nouns: Record<string, string[]> = {}
    const owners: Record<string, string> = {}
    for (const call of implementedNouns()) {
      const noun = call.slice(0, call.indexOf('.'))
      if (this.withheld.has(noun)) continue
      ;(nouns[noun] ??= []).push(call.slice(noun.length + 1))
      owners[noun] = 'engine'
    }
    if (!this.withheld.has('plugin')) {
      nouns.plugin = []
      owners.plugin = 'engine'
    }
    const streams: Record<string, string[]> = {}
    for (const [noun, entry] of this.pluginNouns) {
      if (folding.includes(entry.seat)) continue
      nouns[noun] = [...entry.methods]
      owners[noun] = entry.seat.ref.plugin
      if (entry.streams.length > 0) streams[noun] = [...entry.streams]
    }
    return {
      nouns,
      owners,
      withheld: Object.fromEntries(this.withheld),
      ...(Object.keys(streams).length > 0 ? { streams } : {}),
    }
  }

  /**
   * `engine.create`: "the fold that builds `$`, once per load, core
   * innermost … `plugins`: the whole set at a load, this plugin alone at its
   * reload". The result is the table every `$` call is then held to: a
   * plugin's noun is served by the seat that added it, a withheld one is
   * refused. "A step that fails unloads its plugin; `$` is rebuilt": the
   * fold runs again without it. Never rejects.
   */
  protected async createEngine(seats: readonly Seat[], options: { alone?: boolean } = {}): Promise<void> {
    let folding = seats.filter(seat => seat.loaded)
    // No step anywhere: `$` is the engine's table, and nothing is to do — a
    // slot whose modules add nothing pays no dispatch.
    if (!this.dispatcher.hasHooksFor('engine.create')) return
    for (let round = 0; folding.length > 0 && !this.disposed; round++) {
      const e = { plugins: folding.map(seat => seat.ref.plugin) }
      this.createFailures.clear()
      let table: EngineTable
      try {
        table = await this.dispatcher.dispatch('engine.create', e, () => this.engineTable(folding), {
          accepts: isEngineTable,
          // Seats loaded alone fold alone, the rest of the table standing;
          // the whole set folds together.
          ...(options.alone ? { onlyGroup: folding.map(seat => seat.key) } : {}),
        })
      } catch (error) {
        this.options.report(`mods: engine.create failed: ${errorMessage(error)}; $ stands as it was`)
        return
      }
      const failed = folding.filter(seat =>
        [...this.createFailures].some(linkId => linkId.startsWith(`${seat.key}#${seat.generation}/`)),
      )
      this.createFailures.clear()
      if (failed.length === 0) {
        this.applyEngineTable(table, folding)
        return
      }
      for (const seat of failed) {
        this.unload(seat, 'failed', 'its engine.create step failed (see the line above); its plugin does not load')
      }
      folding = folding.filter(seat => !failed.includes(seat) && seat.loaded)
      if (round >= this.seats.length) return
    }
  }

  /** Read the fold's result into the tables `serveCall` consults. */
  private applyEngineTable(table: EngineTable, folding: readonly Seat[]): void {
    for (const seat of folding) this.dropNouns(seat)
    for (const [noun, methods] of Object.entries(table.nouns)) {
      const owner = table.owners[noun]
      if (owner === undefined || owner === 'engine') continue
      const seat = folding.find(s => s.ref.plugin === owner && s.loaded) ?? this.pluginNouns.get(noun)?.seat
      if (!seat?.loaded) continue
      const streams = (table.streams?.[noun] ?? []).filter(method => methods.includes(method))
      this.pluginNouns.set(noun, { seat, methods, streams })
    }
    // A noun of the engine's missing from the table was withheld — by the
    // step the table names, or by the one that returned without `next`.
    const engineNouns = new Set(implementedNouns().map(call => call.slice(0, call.indexOf('.'))))
    engineNouns.add('plugin')
    for (const noun of engineNouns) {
      if (noun in table.nouns) this.withheld.delete(noun)
      else {
        const by = table.withheld[noun] ?? table.withheldAll ?? this.withheld.get(noun) ?? 'a plugin'
        if (!this.withheld.has(noun)) this.options.report(`${by}: $.${noun} is withheld at engine.create`)
        this.withheld.set(noun, by)
      }
    }
    for (const seat of folding) {
      const state = this.states.get(seat)
      if (state?.state === 'loaded') this.note(seat, { state: 'loaded', ...(state.events ? { events: state.events } : {}) })
      const provided = [...this.pluginNouns].filter(([, entry]) => entry.seat === seat).map(([noun]) => noun)
      if (provided.length > 0) this.options.report(`${seat.ref.plugin}: added $.${provided.join(', $.')} at engine.create`)
    }
    for (const seat of this.seats) this.tellNounStreams(seat)
  }

  /** The plugin nouns' streaming methods, by noun. */
  private nounStreams(): Record<string, string[]> {
    const streams: Record<string, string[]> = {}
    for (const [noun, entry] of this.pluginNouns) if (entry.streams.length > 0) streams[noun] = [...entry.streams]
    return streams
  }

  /** Tell a loaded seat's worker which plugin-noun methods stream. */
  protected tellNounStreams(seat: Seat): void {
    seat.loaded?.instance.setNounStreams(this.nounStreams())
  }

  /** "A module calling a noun no plugin provides", or hooking one by name:
   *  refused once the fold has run, naming the call. True when the seat
   *  stands. */
  protected admitPluginNounCalls(seat: Seat): boolean {
    if (!seat.loaded) return false
    if (this.pluginNouns.size > 0) this.tellNounStreams(seat)
    const provides = (call: string): boolean => {
      const noun = call.slice(0, call.indexOf('.'))
      return this.pluginNouns.get(noun)?.methods.includes(call.slice(noun.length + 1)) === true
    }
    const provided = this.pluginNouns.size > 0 ? ` (the plugins provide: ${this.pluginNounEvents().join(', ')})` : ''
    const unraised = (seat.tentative ?? []).filter(pattern => !provides(pattern))
    seat.tentative = []
    if (unraised.length > 0) {
      this.unload(
        seat,
        'refused',
        `it hooks ${unraised.length === 1 ? 'an event' : 'events'} this engine does not raise yet: ${unraised.join(', ')}` +
          ` (no loaded plugin's engine.create step adds the noun${provided})`,
      )
      return false
    }
    if (!seat.uses) return true
    const missing = pluginNounCalls(seat.uses).filter(({ call }) => !provides(call))
    if (missing.length === 0) return true
    this.unload(
      seat,
      'refused',
      `it calls ${missing.map(({ call }) => `$.${call}`).join(', ')}, which no loaded plugin's engine.create step provides${provided}`,
    )
    return false
  }

  /** A loaded seat that is not to stay loaded (its step failed, it calls
   *  what nothing provides): its worker closed, its hooks and nouns out,
   *  reported. */
  private unload(seat: Seat, state: 'refused' | 'failed', reason: string): void {
    const loaded = seat.loaded
    seat.loaded = undefined
    if (loaded) {
      loaded.instance.dispose()
      loaded.worker.close()
    }
    this.bookings?.dropSeat(seat.key)
    this.dispatcher.unregister(seat.key)
    this.commands.unregisterSeat(seat.key)
    this.dropNouns(seat)
    this.forgetTools(seat.ref.plugin)
    this.note(seat, { state, reason })
    this.options.report(`${seat.ref.plugin}: the hooks module was ${state === 'refused' ? 'refused' : 'not loaded'} — ${reason}`)
  }

  /** The seat's nouns leave `$`, and what its plugin withheld is withheld
   *  no more. */
  protected dropNouns(seat: Seat): void {
    for (const [noun, entry] of [...this.pluginNouns]) if (entry.seat === seat) this.pluginNouns.delete(noun)
    if (!this.seats.some(other => other !== seat && other.ref.plugin === seat.ref.plugin && other.loaded)) {
      for (const [noun, by] of [...this.withheld]) if (by === seat.ref.plugin) this.withheld.delete(noun)
    }
  }

  /** The loaded seats each seat calls a plugin noun of, itself left out. */
  private providersOf(seat: Seat): Seat[] {
    if (!seat.uses) return []
    const providers: Seat[] = []
    for (const { noun } of pluginNounCalls(seat.uses)) {
      const provider = this.pluginNouns.get(noun)?.seat
      if (provider && provider !== seat && provider.loaded && !providers.includes(provider)) providers.push(provider)
    }
    return providers
  }

  /** The plugins whose modules call a noun `seat` provides, in list order. */
  protected usedBy(seat: Seat): string[] {
    const users: string[] = []
    for (const other of this.seats) {
      if (!other.loaded || other.ref.plugin === seat.ref.plugin) continue
      if (this.providersOf(other).includes(seat) && !users.includes(other.ref.plugin)) users.push(other.ref.plugin)
    }
    return users
  }

  /**
   * The first `session.start` in layers: a seat runs after every provider
   * beneath it, providers of providers included. Seats in one cycle of calls
   * share a layer, so chain order stands among them, as it does within any
   * layer. Where a `prepend` or `append` seat hooks `session.start`, chain
   * order stands for everyone: one layer.
   */
  protected override startLayers(): readonly (readonly string[])[] | undefined {
    const loaded = this.seats.filter(seat => seat.loaded)
    if (loaded.length < 2 || this.pluginNouns.size === 0) return undefined
    const ordered = new Set(loaded.filter(seat => seat.ref.tier === 'prepend' || seat.ref.tier === 'append').map(seat => seat.ref.plugin))
    if (ordered.size > 0 && this.dispatcher.hasHooksFor('session.start', link => ordered.has(link.plugin))) return undefined
    const component = stronglyConnected(loaded, seat => this.providersOf(seat))
    const depth = new Map<number, number>()
    const depthOf = (id: number, seen: Set<number>): number => {
      const known = depth.get(id)
      if (known !== undefined) return known
      seen.add(id)
      let deepest = -1
      for (const seat of loaded) {
        if (component.get(seat) !== id) continue
        for (const provider of this.providersOf(seat)) {
          const below = component.get(provider)!
          if (below !== id && !seen.has(below)) deepest = Math.max(deepest, depthOf(below, seen))
        }
      }
      seen.delete(id)
      depth.set(id, deepest + 1)
      return deepest + 1
    }
    const layers: string[][] = []
    for (const seat of loaded) {
      const at = depthOf(component.get(seat)!, new Set())
      ;(layers[at] ??= []).push(seat.key)
    }
    const kept = layers.filter(layer => layer !== undefined && layer.length > 0)
    return kept.length > 1 ? kept : undefined
  }

  /** A `$` call of a noun a plugin added: raised like any other, its core
   *  the providing seat's worker. */
  protected servePluginNoun(call: ModCall, entry: PluginNounEntry): Promise<unknown> {
    const provider = entry.seat
    if (entry.streams.includes(call.method)) {
      return Promise.reject(
        new TypeError(`$.${call.noun}.${call.method} streams: read it with for await, not as one answer`),
      )
    }
    if (!entry.methods.includes(call.method)) {
      const error = new Error(
        `$.${call.noun}.${call.method} is not a method ${provider.ref.plugin} provides ` +
          `(it provides: ${entry.methods.map(method => `${call.noun}.${method}`).join(', ')})`,
      )
      error.name = 'NotSupportedError'
      return Promise.reject(error)
    }
    const e: unknown = call.args.length > 0 ? call.args[0] : {}
    return this.dispatcher
      .dispatch(
        `${call.noun}.${call.method}`,
        e,
        async arrived => {
          const loaded = provider.loaded
          if (!loaded) {
            throw new Error(`$.${call.noun}.${call.method}: ${provider.ref.plugin}, which provides it, is not loaded`)
          }
          const args = call.args.length > 0 ? [arrived, ...call.args.slice(1)] : []
          return { value: await loaded.instance.serve(call.noun, call.method, args, call.plugin, call.signal) }
        },
        {
          context: call.context,
          scope: call.scope,
          ...(call.signal ? { signal: call.signal } : {}),
          accepts: result => isOpResult(result, undefined),
        },
      )
      .then(result => {
        const settled = result as { value?: unknown; deny?: string }
        if (typeof settled.deny === 'string') {
          const error = new Error(settled.deny)
          error.name = 'DeniedError'
          throw error
        }
        return settled.value
      })
  }

  /**
   * A `$` call of a plugin noun's streaming method (`async *`), read as
   * `$.process.spawn` is: generator hooks rewrite the pieces, the providing
   * seat's method is core. Plain hooks on the event wrap that stream: each
   * hears the call and, from its `next`, the result once the pieces have
   * passed — never the pieces. Nothing runs before the first pull; leaving the
   * loop closes everything beneath, the method's `{ signal }` included.
   */
  protected servePluginNounStream(call: ModCall, entry: PluginNounEntry): DispatchedStream<unknown, unknown> {
    const provider = entry.seat
    const event = `${call.noun}.${call.method}`
    if (!entry.streams.includes(call.method)) {
      const error = new TypeError(
        entry.methods.includes(call.method)
          ? `$.${event} answers once: await it, it is not a stream`
          : `$.${event} is not a method ${provider.ref.plugin} provides`,
      )
      return refusedStream(error)
    }
    const e: unknown = call.args.length > 0 ? call.args[0] : {}
    const pieces = (arrived: unknown): DispatchedStream<unknown, unknown> =>
      this.dispatcher.dispatchStream(
        event,
        arrived,
        given => {
          const loaded = provider.loaded
          if (!loaded) throw new Error(`$.${event}: ${provider.ref.plugin}, which provides it, is not loaded`)
          return loaded.instance.serveStream(call.noun, call.method, [given], call.plugin)
        },
        {
          context: call.context,
          scope: call.scope,
          budgetPer: 'pull',
          ...(call.signal ? { signal: call.signal } : {}),
          // A method's or a hook's return value is any data, or none.
          accepts: () => true,
        },
      )
    if (!this.dispatcher.hasHooksFor(event, undefined, false)) return pieces(e)
    const dispatcher = this.dispatcher
    return streamWithResult(async function* () {
      let inner: DispatchedStream<unknown, unknown> | undefined
      let innerSettled = false
      let opened!: () => void
      const openedOnce = new Promise<void>(resolve => {
        opened = resolve
      })
      let finish!: { resolve: (value: unknown) => void; reject: (error: unknown) => void }
      const finished = new Promise<unknown>((resolve, reject) => {
        finish = { resolve, reject }
      })
      finished.catch(() => undefined)
      const controller = new AbortController()
      const onCallerAbort = (): void => controller.abort()
      call.signal?.addEventListener('abort', onCallerAbort, { once: true })
      const outer = dispatcher.dispatch(
        event,
        e,
        async arrived => {
          if (inner) throw new Error(`$.${event}: a streamed call runs beneath once`)
          inner = pieces(arrived)
          opened()
          return { value: await finished }
        },
        {
          context: call.context,
          scope: call.scope,
          signal: controller.signal,
          accepts: result => isOpResult(result, undefined),
        },
      )
      const settled = outer.then(
        result => ({ ok: true as const, result }),
        error => ({ ok: false as const, error }),
      )
      try {
        await Promise.race([openedOnce, settled])
        if (inner) {
          try {
            for (;;) {
              const step = await inner.next()
              if (step.done === true) {
                innerSettled = true
                finish.resolve(step.value)
                break
              }
              yield step.value
            }
          } catch (error) {
            innerSettled = true
            finish.reject(error)
          }
        }
        const outcome = await settled
        if (!outcome.ok) throw outcome.error
        const answer = outcome.result as { value?: unknown; deny?: string }
        if (typeof answer.deny === 'string') {
          const error = new Error(answer.deny)
          error.name = 'DeniedError'
          throw error
        }
        return answer.value
      } finally {
        call.signal?.removeEventListener('abort', onCallerAbort)
        if (inner && !innerSettled) {
          finish.reject(new Error(`$.${event}: the stream was closed before its end`))
          await inner.return(undefined).catch(() => undefined)
        }
        controller.abort()
      }
    })
  }
}

/** Each node's strongly connected component, numbered (Tarjan). */
function stronglyConnected<T>(nodes: readonly T[], edges: (node: T) => readonly T[]): Map<T, number> {
  const index = new Map<T, number>()
  const low = new Map<T, number>()
  const onStack = new Set<T>()
  const stack: T[] = []
  const component = new Map<T, number>()
  let next = 0
  let count = 0
  const visit = (node: T): void => {
    index.set(node, next)
    low.set(node, next)
    next += 1
    stack.push(node)
    onStack.add(node)
    for (const to of edges(node)) {
      if (!nodes.includes(to)) continue
      if (!index.has(to)) {
        visit(to)
        low.set(node, Math.min(low.get(node)!, low.get(to)!))
      } else if (onStack.has(to)) {
        low.set(node, Math.min(low.get(node)!, index.get(to)!))
      }
    }
    if (low.get(node) === index.get(node)) {
      for (;;) {
        const member = stack.pop()!
        onStack.delete(member)
        component.set(member, count)
        if (member === node) break
      }
      count += 1
    }
  }
  for (const node of nodes) if (!index.has(node)) visit(node)
  return component
}

/** A noun a plugin's `engine.create` step added: who serves it, its methods,
 *  and those of them written `async *`. */
export type PluginNounEntry = { seat: Seat; methods: readonly string[]; streams: readonly string[] }

function isPluginRegisterResult(value: unknown): boolean {
  if (!isRecord(value)) return false
  return value.allow === true || typeof value.refuse === 'string'
}
