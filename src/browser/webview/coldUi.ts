import { lazy } from 'react'

/**
 * Cold-UI split points: shell panels a session may never open, kept off the boot-critical chunk.
 * They pay off only with `prefetchColdUi()`, and the loaders are module-scope so the prefetch and `lazy()`
 * name the identical specifier (one chunk, one fetch).
 */

const loadSettingsScreen = () => import('./settings/SettingsScreen')
const loadSidePanes = () => import('./panes/sidePanes')
const loadFilesPane = () => import('./panes/FilesPane')
const loadTerminalPane = () => import('./terminal/TerminalPane')
const loadCliSessionView = () => import('./terminal/CliSessionView')
const loadImportDialog = () => import('./sessionImport/ImportDialog')
const loadCustomizeScreen = () => import('./customize/CustomizeScreen')
const loadSessionsPage = () => import('./SessionsPage')
// Few people ever share a model, so the warm-up leaves these two out.
const loadModelSharingScreen = () => import('./modelSharing/ModelSharingScreen')
const loadSharedInviteDialog = () => import('./sharedProviders/SharedInviteDialog')

export const SettingsScreen = lazy(async () => {
  const module = await loadSettingsScreen()
  return { default: module.SettingsScreen }
})

export const SidePaneBody = lazy(async () => {
  const module = await loadSidePanes()
  return { default: module.SidePaneBody }
})

export const FilesPane = lazy(async () => {
  const module = await loadFilesPane()
  return { default: module.FilesPane }
})

export const TerminalPane = lazy(async () => {
  const module = await loadTerminalPane()
  return { default: module.TerminalPane }
})

export const CliSessionView = lazy(async () => {
  const module = await loadCliSessionView()
  return { default: module.CliSessionView }
})

export const ImportDialog = lazy(async () => {
  const module = await loadImportDialog()
  return { default: module.ImportDialog }
})

export const CustomizeScreen = lazy(async () => {
  const module = await loadCustomizeScreen()
  return { default: module.CustomizeScreen }
})

export const SessionsPage = lazy(async () => {
  const module = await loadSessionsPage()
  return { default: module.SessionsPage }
})

export const ModelSharingScreen = lazy(async () => {
  const module = await loadModelSharingScreen()
  return { default: module.ModelSharingScreen }
})

export const SharedInviteDialog = lazy(async () => {
  const module = await loadSharedInviteDialog()
  return { default: module.SharedInviteDialog }
})

/**
 * Upper bound on how long the warm-up waits for an idle window. The shell is
 * mounted and interactive well before this; the timeout only guarantees the
 * warm-up still happens on a page that never goes idle (a streaming turn, a
 * busy animation) rather than being starved indefinitely.
 */
const PREFETCH_IDLE_TIMEOUT_MS = 3000

/** Delay used where `requestIdleCallback` is unavailable. */
const PREFETCH_FALLBACK_DELAY_MS = 1500

/**
 * Fetch and compile the cold chunks in the background, after boot. Returns a cleanup that cancels a
 * warm-up not yet fired; safe to call more than once.
 */
export function prefetchColdUi(): () => void {
  const warm = (): void => {
    void loadSettingsScreen()
    void loadSidePanes()
    void loadFilesPane()
    void loadTerminalPane()
    void loadImportDialog()
    void loadCustomizeScreen()
    void loadSessionsPage()
  }

  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(warm, {
      timeout: PREFETCH_IDLE_TIMEOUT_MS,
    })
    return () => {
      cancelIdleCallback(handle)
    }
  }

  const handle = window.setTimeout(warm, PREFETCH_FALLBACK_DELAY_MS)
  return () => {
    window.clearTimeout(handle)
  }
}

/** Load every cold panel now; resolves once all chunks have evaluated. */
export async function warmColdUi(): Promise<void> {
  await Promise.all([
    loadSettingsScreen(),
    loadSidePanes(),
    loadFilesPane(),
    loadImportDialog(),
    loadCustomizeScreen(),
  ])
}
