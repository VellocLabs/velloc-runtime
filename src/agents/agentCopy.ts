/**
 * The working copy a sub-agent started with `isolation: "worktree"` runs in
 * (F-25): a mod's where a `vcs.isolate` hook makes one, else a git worktree of
 * the engine's. Without a git repository, or on any failure of the engine's own
 * making, the sub-agent shares its parent's folder. A copy that holds no work
 * is taken away once the sub-agent ends.
 */

import type { VcsCopy, VcsOpened } from '../mods/vcs/modVcs'
import type { VcsIsolateResult, VcsStatusResult } from '../mods/vcs/vcsTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import {
  agentSlug,
  closeAgentCheckout,
  openAgentCheckout,
  worktreeHasChanges,
  type AgentWorktree,
} from '../utils/agentWorktree'
import { fsForContext } from '../utils/fs/runtimeFs'
import { mainRepoRoot } from '../utils/gitInfo'

export type SubagentCopy =
  | { denied: string }
  | {
      denied?: undefined
      /** Where the sub-agent's storage stays, when its folder moves. */
      projectRoot?: string
      cwd?: string
      /** What the sub-agent reads of its folder, ahead of its task. */
      note?: string
      /** Settles the copy; run once, when the sub-agent has ended. */
      onCleanup?: () => Promise<void>
    }

const SHARED: SubagentCopy = {}

/** The name an agent's copy is known by; no mod's own copy takes the form. */
export function agentCopyName(agentId: string): string {
  return `agent-${agentSlug(agentId)}`
}

type Made = { repoRoot: string; worktree: AgentWorktree }

async function makeWorktree(context: ToolCallContext, agentId: string): Promise<Made | null> {
  try {
    const repoRoot = await mainRepoRoot(context.options.projectRoot, fsForContext(context))
    if (!repoRoot) return null
    const worktree = await openAgentCheckout(context, repoRoot, agentId)
    return worktree && { repoRoot, worktree }
  } catch {
    return null
  }
}

function settling(context: ToolCallContext, { repoRoot, worktree }: Made): () => Promise<void> {
  return async () => {
    try {
      if (!(await worktreeHasChanges(context, worktree))) await closeAgentCheckout(context, repoRoot, worktree)
    } catch {
      // leave the worktree in place
    }
  }
}

function inWorktree(made: Made | null, onCleanup: (made: Made) => () => Promise<void>): SubagentCopy {
  if (!made) return SHARED
  return { projectRoot: made.repoRoot, cwd: made.worktree.checkoutDir, onCleanup: onCleanup(made) }
}

/** The line a sub-agent in a mod's copy reads ahead of its task. */
export function agentCopyNote(copy: VcsCopy): string {
  if (copy.isInPlace) {
    return `You share this folder with the agent that started you, and others may change files in it as you work. Your own work here is tracked by ${copy.vcs} as "${copy.name}".`
  }
  const branch = copy.branch !== undefined ? ` on ${copy.branch}` : ''
  return `Your working directory is a copy of ${copy.from} made for you, kept by ${copy.vcs}${branch}.`
}

/** Opens the copy of the sub-agent about to run as `agentId`. */
export async function openSubagentCopy(context: ToolCallContext, agentId: string): Promise<SubagentCopy> {
  const vcs = context.options.mods?.vcs
  if (!vcs?.hasCopyHooks()) return inWorktree(await makeWorktree(context, agentId), made => settling(context, made))

  const from = context.options.cwd
  const parentAgentId = context.options.mods?.agentId
  let made: Made | null = null
  const make = async (): Promise<VcsIsolateResult> => {
    made = await makeWorktree(context, agentId)
    if (!made) return { deny: `no git worktree could be made of ${from}` }
    const { checkoutDir, branch, baseCommit } = made.worktree
    return { path: checkoutDir, vcs: 'git', branch, ...(baseCommit ? { revision: baseCommit } : {}) }
  }
  const name = agentCopyName(agentId)
  let opened: VcsOpened
  try {
    opened = await vcs.open(
      { name, from, for: 'agent', agentId, ...(parentAgentId !== undefined ? { parentAgentId } : {}), base: 'head' },
      make,
      context.cancelSource?.signal,
    )
  } catch (error) {
    if (made) await settling(context, made)()
    throw error
  }
  if (opened.kind === 'denied') return { denied: opened.reason }
  if (opened.kind === 'none') return SHARED
  if (opened.kind === 'engine') {
    return inWorktree(made, ({ repoRoot, worktree }) => async () => {
      const copy: VcsCopy = {
        name,
        path: worktree.checkoutDir,
        vcs: 'git',
        branch: worktree.branch,
        ...(worktree.baseCommit ? { revision: worktree.baseCommit } : {}),
        agentId,
        from,
        isInPlace: false,
      }
      await vcs.settle(copy, ENDED, {
        status: (): Promise<VcsStatusResult> => vcs.readGit(worktree.checkoutDir, worktree.baseCommit),
        remove: () => closeAgentCheckout(context, repoRoot, worktree),
      })
    })
  }
  const { copy } = opened
  return {
    ...(copy.isInPlace ? {} : { projectRoot: context.options.projectRoot, cwd: copy.path }),
    note: agentCopyNote(copy),
    onCleanup: async () => {
      await vcs.settle(copy, ENDED)
    },
  }
}

const ENDED = 'the subagent ended'
