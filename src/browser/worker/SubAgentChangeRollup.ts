/** Contract: the file changes of sub-agent runs, rolled up to the user-facing session that owns them; finished runs keep hunks only for the newest few. (F-2) */
import type { TaskRegistry } from './TaskRegistry'
import type { NexusAgentChangeSection } from '../bridge/protocol/ui'
import {
  MAX_SUBAGENT_CHANGE_DETAILS,
  type SubAgentRunState,
  type FinishedSubAgentRecord,
} from './taskTypes'
import {
  isSubAgentSessionId,
  resolveTaskOrigin,
  type TaskOriginLink,
} from './taskProjection'
import {
  byTurnStartDesc,
  toTurnDiffMeta,
  type TurnFileChange,
  type TurnFullDiff,
} from '../../utils/turnDiffs'
import type { SubAgentHost } from './subAgentHost'

export class SubAgentChangeRollup {
  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly registry: TaskRegistry<any, any>,
    private readonly host: SubAgentHost,
    private readonly agentTask: (id: string) => SubAgentRunState | undefined,
    private readonly finishedAgent: (id: string) => FinishedSubAgentRecord | undefined,
  ) {}

  /** The user-facing session a sub-agent launched from `spawnerSessionId`
   *  belongs to, or null when the chain is broken. */
  ownerSessionOf(spawnerSessionId: string): string | null {
    if (!isSubAgentSessionId(spawnerSessionId)) return spawnerSessionId || null
    return resolveTaskOrigin(spawnerSessionId, id => this.originLink(id))?.ownerSessionId ?? null
  }

  /** The file-change sections of every sub-agent `ownerSessionId` owns that
   *  changed a file: newest-started first, each turn newest first, no hunks. */
  changeSections(ownerSessionId: string): NexusAgentChangeSection[] {
    const sections: Array<NexusAgentChangeSection & { startedAt: number }> = []
    const add = (
      run: ChangeSource,
      status: NexusAgentChangeSection['status'],
    ): void => {
      const turns = run.changes?.filter(turn => turn.files.length > 0) ?? []
      if (turns.length === 0) return
      if (this.ownerSessionOf(run.spawnerSessionId) !== ownerSessionId) return
      sections.push({
        taskId: run.taskId,
        description: run.description,
        ...(run.agentType ? { agentType: run.agentType } : {}),
        status,
        ...(run.workDir ? { workDir: run.workDir } : {}),
        turns: turns.map(toTurnDiffMeta).sort(byTurnStartDesc),
        startedAt: run.startedAt,
      })
    }
    for (const run of this.registry.liveByType('local_agent')) add(run, 'running')
    for (const rec of this.registry.finishedByType('local_agent')) add(rec, rec.status)
    sections.sort((a, b) => b.startedAt - a.startedAt)
    return sections.map(({ startedAt: _startedAt, ...section }) => section)
  }

  /** One turn's file changes (with hunks, when kept) of a sub-agent by its
   *  public task id; null when the agent or the turn is unknown. */
  turnDiffFiles(taskId: string, turnIndex: number): TurnFileChange[] | null {
    const id = this.registry.resolveNative(taskId)
    const changes = (this.agentTask(id) ?? this.finishedAgent(id))?.changes
    return changes?.find(turn => turn.turnIndex === turnIndex)?.files ?? null
  }

  private originLink(nativeSessionId: string): TaskOriginLink | undefined {
    return this.agentTask(nativeSessionId) ?? this.finishedAgent(nativeSessionId)
  }

  notifyChanges(spawnerSessionId: string): void {
    const owner = this.ownerSessionOf(spawnerSessionId)
    if (owner) this.host.agentChangesChanged?.(owner)
  }

  /** Keeps the hunks of the newest {@link MAX_SUBAGENT_CHANGE_DETAILS}
   *  finished records that have changes; older ones keep counts only. */
  dropOldChangeHunks(): void {
    // Newest recorded first; reversed before the stable sort so runs that
    // finished in the same millisecond keep the later-recorded one.
    const withHunks: FinishedSubAgentRecord[] = [...this.registry.finishedByType('local_agent')]
      .reverse()
      .filter(rec => rec.changes?.some(hasHunks))
      .sort((a, b) => b.finishedAt - a.finishedAt)
    for (const rec of withHunks.slice(MAX_SUBAGENT_CHANGE_DETAILS)) {
      rec.changes = rec.changes!.map(withoutHunks)
    }
  }
}

/** What a change section is built from: a live run or a finished record. */
type ChangeSource = Pick<
  FinishedSubAgentRecord,
  'taskId' | 'spawnerSessionId' | 'description' | 'agentType' | 'workDir' | 'changes' | 'startedAt'
>

function hasHunks(turn: TurnFullDiff): boolean {
  return turn.files.some(file => file.hunks.length > 0)
}

/** A turn's changes with the hunks dropped and the counts kept. */
function withoutHunks(turn: TurnFullDiff): TurnFullDiff {
  return { ...turn, files: turn.files.map(file => ({ ...file, hunks: [] })) }
}
