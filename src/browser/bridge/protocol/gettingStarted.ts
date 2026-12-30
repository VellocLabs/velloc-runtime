/**
 * Bridge namespace: `gettingStarted` — what the first screen remembers (F-17),
 * in the `gettingStarted` section of `~/.velloc/settings.json`, owned by the
 * SharedWorker. `setField` takes a sparse patch (`null` clears); every change
 * is pushed as `gettingStarted.changed` with the same values.
 */

export type GettingStartedValues = {
  /** The person hid the setup card. */
  hidden: boolean
}

export type GettingStartedBridgeActionMap = {
  snapshot: {
    payload: Record<string, never>
    result: { values: GettingStartedValues }
  }
  setField: {
    payload: { patch: { hidden?: boolean | null } }
    result: { ok: true; values: GettingStartedValues }
  }
}
