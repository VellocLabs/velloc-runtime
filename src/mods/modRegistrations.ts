/**
 * What `$.command.register`, `$.tool.register` and `$.agent.register` have
 * standing in a session (F-25): each answer carries an id, and the answer's
 * `dispose()` names it. A registration stands until its name is registered
 * with another spec, its module is reloaded or removed, or it is disposed.
 * Pure.
 */

export type ModRegistrationNoun = 'command' | 'tool' | 'agent'

/** The wire method behind an answer's `dispose()`. Not a noun method: it is
 *  served ahead of the table and raises no event. */
export const REGISTRATION_DISPOSE_METHOD = 'register.dispose'

export function isRegistrationNoun(noun: string): noun is ModRegistrationNoun {
  return noun === 'command' || noun === 'tool' || noun === 'agent'
}

export type ModRegistration = {
  readonly id: number
  readonly noun: ModRegistrationNoun
  /** The spec's `name`, as the module wrote it. */
  readonly name: string
  readonly plugin: string
  readonly seat: string | undefined
}

type Standing = ModRegistration & { readonly specDigest: string; readonly epoch: number | undefined }

/** A spec's digest and length: equality is all the ledger asks, and a long
 *  agent prompt should not sit in it until a same-name register replaces it. */
function specDigest(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`
}

/** Who registered: the plugin and its module's seat. */
export type ModRegistrant = { readonly plugin: string; readonly seat?: string }

// Never reused, so an id from a runtime that was rebuilt names nothing.
let issued = 0

/** A command's name is the session's; a tool's or an agent type's is its plugin's. */
function keyOf(noun: ModRegistrationNoun, name: string, plugin: string): string {
  return noun === 'command' ? `command\u0000${name}` : `${noun}\u0000${plugin}\u0000${name}`
}

export class ModRegistrations {
  private readonly standingByKey = new Map<string, Standing>()
  private readonly underWay = new Map<string, Set<Promise<void>>>()

  /**
   * @param epochOf The load a seat is at now, `undefined` once it is gone. A
   *   registration made at another load no longer stands.
   */
  constructor(private readonly epochOf: (seat: string | undefined) => number | undefined = () => 0) {}

  /** A register reached core: the id its answer carries. The same module
   *  registering the same spec again keeps the id it had. */
  landed<S extends { name: string }>(noun: ModRegistrationNoun, spec: S, by: ModRegistrant): number {
    const key = keyOf(noun, spec.name, by.plugin)
    const digest = specDigest(JSON.stringify(spec))
    const epoch = this.epochOf(by.seat)
    const before = this.standingByKey.get(key)
    if (before && before.plugin === by.plugin && before.seat === by.seat && before.epoch === epoch && before.specDigest === digest) {
      return before.id
    }
    const id = ++issued
    this.standingByKey.set(key, { id, noun, name: spec.name, plugin: by.plugin, seat: by.seat, specDigest: digest, epoch })
    return id
  }

  /** The registration `id` names, while it stands. */
  standing(id: number): ModRegistration | undefined {
    for (const entry of this.standingByKey.values()) {
      if (entry.id !== id) continue
      return this.epochOf(entry.seat) === entry.epoch ? entry : undefined
    }
    return undefined
  }

  drop(registration: ModRegistration): void {
    const key = keyOf(registration.noun, registration.name, registration.plugin)
    if (this.standingByKey.get(key)?.id === registration.id) this.standingByKey.delete(key)
  }

  /** A register of that name is under way until `work` settles. */
  track(noun: ModRegistrationNoun, name: string, plugin: string, work: Promise<unknown>): void {
    const key = keyOf(noun, name, plugin)
    const done = work.then(
      () => undefined,
      () => undefined,
    )
    const set = this.underWay.get(key) ?? new Set<Promise<void>>()
    this.underWay.set(key, set)
    set.add(done)
    void done.then(() => {
      set.delete(done)
      if (set.size === 0 && this.underWay.get(key) === set) this.underWay.delete(key)
    })
  }

  /** Resolves once every register of that name now under way has settled. */
  async settled(registration: ModRegistration): Promise<void> {
    const set = this.underWay.get(keyOf(registration.noun, registration.name, registration.plugin))
    if (set && set.size > 0) await Promise.all([...set])
  }
}

const fallback = new WeakMap<object, ModRegistrations>()

/** The session's registrations: its own, or one kept for a host that brings none. */
export function modRegistrationsOf(session: { registrations?: ModRegistrations }): ModRegistrations {
  if (session.registrations) return session.registrations
  let kept = fallback.get(session)
  if (!kept) {
    kept = new ModRegistrations()
    fallback.set(session, kept)
  }
  return kept
}
