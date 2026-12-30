/**
 * Bridge namespace: `gettingStarted` — what the first screen remembers (F-17),
 * in the `gettingStarted` section of `~/.velloc/settings.json`, owned by the
 * SharedWorker. `setField` takes a sparse patch (`null` clears); every change
 * is pushed as `gettingStarted.changed` with the same values.
 */

export type GettingStartedValues = {
  /** The person hid the setup card. */
  hidden: boolean
  /** Starting suggestions show again from this many used sessions on; 0 when nobody asked for them again. */
  suggestionsFrom: number
}

export type GettingStartedBridgeActionMap = {
  snapshot: {
    payload: Record<string, never>
    result: { values: GettingStartedValues }
  }
  setField: {
    payload: { patch: { hidden?: boolean | null; suggestionsFrom?: number | null } }
    result: { ok: true; values: GettingStartedValues }
  }
}
