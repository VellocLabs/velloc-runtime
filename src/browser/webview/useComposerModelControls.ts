import { latestRoutedVia, liveRouteMemberReader } from './routeDisplay'
import { useMemo, useRef } from 'react'
import { BrowserComposerAttachmentAdapter } from './BrowserComposerAttachmentAdapter'
import { getSupportsImageInputForModel } from '../../engine/contextWindow'
import { type SessionEffortContextValue } from './ComposerEffortPicker'
import { isTeammateSessionId } from '../../utils/sidechainStoragePaths'
import type { createConfiguredModelCatalog } from './modelCatalog'
import type { TranslateFn } from './i18n'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The composer's model-bound controls: image-input capability, the effort control and the attachment pickers. */
export function useComposerModelControls({
  state,
  configuredCatalog,
  onSelectSessionModel,
  onPickAttachmentFiles,
  t,
}: {
  state: AssistantUiThreadProps['state']
  configuredCatalog: ReturnType<typeof createConfiguredModelCatalog> | undefined
  onSelectSessionModel: AssistantUiThreadProps['onSelectSessionModel']
  onPickAttachmentFiles: AssistantUiThreadProps['onPickAttachmentFiles']
  t: TranslateFn
}) {
  // Per-model image-input capability for the ACTIVE selection, resolved
  // from the curated catalog (engine/contextWindow.ts). Kept in a ref so the
  // once-constructed attachment adapter always probes the LATEST value —
  // the selection changes underneath it (model picker, session switch)
  // without the adapter being rebuilt.
  const supportsImageInput = getSupportsImageInputForModel(
    state.snapshot?.currentSelection?.modelId ?? state.snapshot?.activeModelId,
    state.snapshot?.currentSelection?.providerId,
  )
  const supportsImageInputRef = useRef(supportsImageInput)
  supportsImageInputRef.current = supportsImageInput
  const composerModelCapabilities = useMemo(
    () => ({ supportsImageInput }),
    [supportsImageInput],
  )

  // The composer's effort control: this session's model and effort, applied
  // to this session only. A teammate shows it inert — it keeps the effort its
  // lead started it on (the page refuses the change anyway,
  // useMultiSessionClients.setModelSelectionForSession).
  const effortSessionId = state.snapshot?.sessionId
  const effortTeammate = !!effortSessionId && isTeammateSessionId(effortSessionId)
  const readLiveRouteMember = useMemo(() => liveRouteMemberReader(), [state.snapshot?.sessionId])
  const routeMember = useMemo(
    () => readLiveRouteMember(state.liveEvents) ?? latestRoutedVia(state.transcriptMessages),
    [readLiveRouteMember, state.liveEvents, state.transcriptMessages],
  )
  const sessionEffort = useMemo<SessionEffortContextValue | null>(
    () =>
      onSelectSessionModel && effortSessionId
        ? {
            catalog: configuredCatalog,
            selection: state.snapshot?.currentSelection,
            disabled: effortTeammate,
            inertWhy: effortTeammate
              ? t('composerEffort.teammateLocked')
              : undefined,
            ...(routeMember ? { routeMember } : {}),
            onSelect: selection =>
              onSelectSessionModel(effortSessionId, selection),
          }
        : null,
    [
      onSelectSessionModel,
      effortSessionId,
      configuredCatalog,
      state.snapshot?.currentSelection,
      effortTeammate,
      routeMember,
      t,
    ],
  )

  const attachmentAdapter = useMemo(
    () =>
      new BrowserComposerAttachmentAdapter({
        supportsImageInput: () => supportsImageInputRef.current,
      }),
    [],
  )

  // Native-picker half of the same per-model image gate. The built-in
  // `<input>` path already flips its `accept` via the adapter; the host
  // picker is a separate round-trip, so it gets the live capability injected
  // here at click time — the same ref-mirror trick the adapter uses, so a
  // model switch takes effect without rebuilding the callback.
  const pickAttachmentFilesWithCapability = useMemo(
    () =>
      onPickAttachmentFiles
        ? () =>
            onPickAttachmentFiles({ allowImages: supportsImageInputRef.current })
        : undefined,
    [onPickAttachmentFiles],
  )
  return {
    composerModelCapabilities,
    effortSessionId,
    sessionEffort,
    attachmentAdapter,
    pickAttachmentFilesWithCapability,
  }
}
