import { useMemo } from 'react'
import { type ProjectFolderControls } from '@/components/assistant-ui/thread'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The composer's project-folder chip controls for the active session. */
export function useProjectFolderControls({
  state,
  activeSessionId,
  activeTemplateType,
  onSelectProjectFolder,
  onOpenProjectFolder,
  onRevealProjectFolder,
  onOpenExternalUrl,
}: {
  state: AssistantUiThreadProps['state']
  activeSessionId: AssistantUiThreadProps['activeSessionId']
  activeTemplateType: string | undefined
  onSelectProjectFolder: AssistantUiThreadProps['onSelectProjectFolder']
  onOpenProjectFolder: AssistantUiThreadProps['onOpenProjectFolder']
  onRevealProjectFolder: AssistantUiThreadProps['onRevealProjectFolder']
  onOpenExternalUrl: AssistantUiThreadProps['onOpenExternalUrl']
}) {
  // Drives the composer's project-folder chip (all session types on a
  // picker-capable host). The chip gates itself on `canPick`, so this is
  // provided whenever a snapshot + active session exist. `locked` mirrors the
  // worker-side rebind guard: once the session has messages the folder is fixed.
  const projectFolderControls = useMemo<ProjectFolderControls | null>(() => {
    const snapshot = state.snapshot
    if (!snapshot || !activeSessionId) return null
    return {
      templateType: activeTemplateType ?? '',
      canPick: snapshot.canPickProjectFolder === true,
      projectRoot: snapshot.projectRoot,
      branch: snapshot.projectBranch,
      ...(snapshot.projectBranches ? { branches: snapshot.projectBranches } : {}),
      ...(snapshot.projectRepositoryUrl ? { repositoryUrl: snapshot.projectRepositoryUrl } : {}),
      ...(snapshot.ownWorkspaceRoot ? { ownWorkspaceRoot: snapshot.ownWorkspaceRoot } : {}),
      needsProjectFolder: snapshot.needsProjectFolder === true,
      locked: snapshot.messageCount > 0 || snapshot.recordUnreadable === true,
      onSelectFolder: (path, options) =>
        onSelectProjectFolder?.(activeSessionId, path, options),
      onOpenFolder: onOpenProjectFolder ? () => onOpenProjectFolder(activeSessionId) : undefined,
      onRevealFolder: onRevealProjectFolder,
      onOpenExternalUrl,
    }
  }, [
    state.snapshot,
    activeSessionId,
    activeTemplateType,
    onSelectProjectFolder,
    onOpenProjectFolder,
    onRevealProjectFolder,
    onOpenExternalUrl,
  ])
  return {
    projectFolderControls,
  }
}
