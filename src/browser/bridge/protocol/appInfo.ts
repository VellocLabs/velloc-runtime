/**
 * Bridge namespace: `appInfo` — version strings, the custom webapp URL
 * (`nexus.webapp_url`, applied by `relaunch`), for the About page. C++-served on
 * the guest DIRECT bridge.
 */
/** A process group `purgeRenderCaches` can address. */
export type RenderCacheTarget = 'guest' | 'gpu' | 'agentTabs'

/** What the host did with a `trimWorkingSet` request. */
export type WorkingSetTrimOutcome = 'scheduled' | 'below_spec' | 'unsupported'

export type AppInfoBridgeActionMap = {
  getVersionInfo: {
    payload: Record<string, never>
    result: {
      appVersion: string
      chromiumVersion: string
      /**
       * This machine's network name and operating system (F-24), read at
       * bridge-connect time into `welcome.bootstrap`; an older binary omits both.
       */
      hostName?: string
      /** Human-readable, e.g. `Windows 11` — never a version string alone. */
      osName?: string
    }
  }
  getWebappUrl: {
    payload: Record<string, never>
    result: {
      /** The saved override (empty when none — the built-in agent is used). */
      url: string
      /** The built-in default guest URL (shown as the field's hint/placeholder). */
      defaultUrl?: string
    }
  }
  setWebappUrl: {
    payload: { url: string }
    result: { ok: true }
  }
  /**
   * Restart the client so a saved `setWebappUrl` takes effect — the runtime
   * source is only read at boot. The host replies before it restarts, but the
   * guest is torn down straight after, so the resolved promise is not
   * something to sequence UI on: treat a rejection as the only informative
   * outcome (an older host answers `NOT_IMPLEMENTED`).
   */
  relaunch: {
    payload: Record<string, never>
    result: { ok: true }
  }
  /**
   * Memory pressure to the renderers / GPU process so they drop caches (P-3).
   * `guest` = the Nexus page's renderers (all windows), `agentTabs` = renderers
   * of session-tagged tabs; default `['guest', 'gpu']` at `critical`. A target
   * the host rate-limited is in `throttled`. `trimWorkingSet` asks for a
   * working-set trim (`workingSetTrim` answers); `onlyWhenAppInactive` makes
   * a host with a window in the foreground answer `skipped: 'app_active'`.
   */
  purgeRenderCaches: {
    payload: {
      targets?: RenderCacheTarget[]
      level?: 'moderate' | 'critical'
      trimWorkingSet?: boolean
      onlyWhenAppInactive?: boolean
    }
    result: {
      purged: RenderCacheTarget[]
      throttled: RenderCacheTarget[]
      guestProcesses: number
      agentTabProcesses: number
      gpuProcesses: number
      workingSetTrim?: WorkingSetTrimOutcome
      skipped?: 'app_active'
    }
  }
  /**
   * The code of the last model sharing invite link opened on this computer
   * (F-47), once; no `code` when none waits. `fromClipboard`: nobody opened
   * it, the host found it on the clipboard when it started. A host that lists
   * `appInfo.takeShareInvite` also pushes `onShareInviteArrived`.
   */
  takeShareInvite: {
    payload: Record<string, never>
    result: { code?: string; fromClipboard?: boolean }
  }
  /**
   * This computer's device code for the sharer whose key has the fingerprint
   * `audience`, 32 bytes in base64url (F-47); no `code` when the system has no
   * identifier. For a host that lists `appInfo.getDeviceCode`.
   */
  getDeviceCode: {
    payload: { audience: string }
    result: { code?: string; source?: string }
  }
  /**
   * The code of the last account link opened on this computer in the last ten
   * minutes (F-48), once; no `code` when none waits. A host that lists
   * `appInfo.takeAccountLink` also pushes `onAccountLinkArrived`.
   */
  takeAccountLink: {
    payload: Record<string, never>
    result: { code?: string }
  }
  /**
   * Who is using the models this computer shares (F-47): for each person, how
   * many milliseconds from now they still count, above 0 and at most 30
   * minutes. Each call takes the place of the one before; the host asks before
   * it quits while an entry has not run out. For a host that lists
   * `appInfo.setSharedModelUsers`.
   */
  setSharedModelUsers: {
    payload: { remainingMs: number[] }
    result: { ok: true }
  }
  /**
   * Whether this computer serves shared models, connected people or not. While
   * it does, the host keeps running without a window and the system awake. The
   * last call holds for 2 minutes after the port closed. For a host that lists
   * `appInfo.setServingSharedModels`.
   */
  setServingSharedModels: {
    payload: { serving: boolean }
    result: { ok: true }
  }
  /** Host-pushed event, not a request: an account link waits to be taken. */
  onAccountLinkArrived: {
    payload: Record<string, never>
    result: never
  }
  /** Host-pushed event, not a request: an invite waits to be taken. */
  onShareInviteArrived: {
    payload: Record<string, never>
    result: never
  }
  /**
   * Host-pushed event, not a request: one of the host's windows took the
   * foreground (`active: true`) or none holds it any more (P-3). `false` is
   * repeated on later foreground changes; sent by a host that lists
   * `appInfo.onAppActiveChanged`.
   */
  onAppActiveChanged: {
    payload: { active: boolean }
    result: never
  }
}
