/**
 * Worker-side handlers for the `gettingStarted` bridge namespace (F-17): what
 * the first screen remembers, shared by every window and client.
 */
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  GettingStartedBridgeActionMap,
  GettingStartedValues,
} from '../protocol'
import type { RuntimeFs } from '../../../utils/fs/runtimeFs'
import type { NexusGettingStartedSettings } from '../../../settings/settingsTypes'
import { readUserLayer, updateGettingStartedSettings } from '../../../settings/settingsStore'

export type GettingStartedAdapterContext = {
  /** The user home the settings file is anchored to. */
  homeDir: string
  fs: RuntimeFs
  /** Called after a write, to push `gettingStarted.changed`. */
  broadcastChanged?: (payload: { values: GettingStartedValues }) => void
}

const valuesOf = (stored: NexusGettingStartedSettings | undefined): GettingStartedValues => ({
  hidden: stored?.hidden === true,
  suggestionsFrom: stored?.suggestionsFrom ?? 0,
})

/** Both fields are kept only while they say something, so an untouched file gets no section. */
function patched(
  stored: NexusGettingStartedSettings | undefined,
  patch: GettingStartedBridgeActionMap['setField']['payload']['patch'],
): NexusGettingStartedSettings | undefined {
  const { hidden, suggestionsFrom } = {
    hidden: patch.hidden === undefined ? stored?.hidden : patch.hidden,
    suggestionsFrom: patch.suggestionsFrom === undefined ? stored?.suggestionsFrom : patch.suggestionsFrom,
  }
  const next: NexusGettingStartedSettings = {
    ...(hidden === true ? { hidden } : {}),
    ...(typeof suggestionsFrom === 'number' && Number.isInteger(suggestionsFrom) && suggestionsFrom > 0
      ? { suggestionsFrom }
      : {}),
  }
  return Object.keys(next).length > 0 ? next : undefined
}

async function answer(
  request: BrowserBridgeRequest,
  { homeDir, fs, broadcastChanged }: GettingStartedAdapterContext,
): Promise<unknown> {
  switch (request.route.action as string) {
    case 'snapshot': {
      const { settings } = await readUserLayer(homeDir, fs)
      return { values: valuesOf(settings.gettingStarted) }
    }
    case 'setField': {
      const { patch } = request.payload as GettingStartedBridgeActionMap['setField']['payload']
      const updated = await updateGettingStartedSettings(homeDir, fs, stored => patched(stored, patch))
      const values = valuesOf(updated.gettingStarted)
      broadcastChanged?.({ values })
      return { ok: true, values }
    }
    default:
      return null
  }
}

/** Answers one `gettingStarted.*` request; a failure is an error answer, never a throw. */
export async function handleGettingStartedBridgeRequest(
  request: BrowserBridgeRequest,
  ctx: GettingStartedAdapterContext,
): Promise<BrowserBridgeResponse> {
  const { id, route } = request
  try {
    const result = await answer(request, ctx)
    if (result === null) {
      return { id, route, ok: false, error: { code: 'unknown_action', message: `Unknown gettingStarted action: ${String(route.action)}` } }
    }
    return { id, route, ok: true, result } as BrowserBridgeResponse
  } catch (error) {
    return {
      id,
      route,
      ok: false,
      error: { code: 'getting_started_handler_error', message: error instanceof Error ? error.message : String(error) },
    }
  }
}
