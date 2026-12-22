/**
 * Contract: the commit phase of SuperEdit: gate the touched set, conflict-check it
 * against first-touch baselines, then replay the recorded ops with snapshots (F-21).
 */

import type { Message } from '../../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolCallContext'
import { pathScopeDenial } from '../run/toolPermissionGate'
import { fsForContext, type RuntimeFs } from '../../utils/fs/runtimeFs'
import {
  isFsNotFoundError,
  isFsTransportFailure,
} from '../../utils/fsTransportFailure'
import { dirnameRuntimePath } from '../../utils/runtimePaths'
import {
  OverlayFs,
  type Baseline,
  type CommitOp,
} from '../../browser/runJs/overlayFs'
import { WRITE_TOOL_ID } from '../../prompting/fileToolNames'
import { snapshotTurnForCall } from '../../utils/turnDiffs'
import { captureWorkspaceMutation, observeWorkspaceMutation } from '../../codeReview/mutation-observer'
import { startCommitFileRows } from './superEditFileRows'
import {
  enforcePlanModeWrite,
  fsError,
  gateHook,
  gatePermission,
} from './superEditWorkspaceAccess'

/** Thrown out of `currentDiskState` when the commit-time re-stat failed with
 *  a DISCRIMINATED transient error (the host's EACCES/EBUSY/EUNKNOWN wire
 *  codes) — the path's true state could not be verified, which is neither
 *  "absent" nor "changed": the caller converts it to the `unverifiable`
 *  outcome. */
class FsStatFailedError extends Error {
  constructor(
    readonly path: string,
    readonly cause_: unknown,
  ) {
    super(cause_ instanceof Error ? cause_.message : String(cause_))
    this.name = 'FsStatFailedError'
  }
}

/** Thrown out of `currentDiskState` when the commit-time re-stat failed at the
 *  transport layer — the caller converts it to an honest `unavailable`
 *  outcome instead of a conflict verdict. */
class FsUnavailableError extends Error {
  constructor(
    readonly path: string,
    readonly cause_: unknown,
  ) {
    super(cause_ instanceof Error ? cause_.message : String(cause_))
    this.name = 'FsUnavailableError'
  }
}

// ── commit phase: gate the touched set, conflict-check, execute ──────────────

/** Disk state of a path for the conflict check: only a not-found failure is absent
 *  (`null`); a transport failure throws `FsUnavailableError`; a transient stat
 *  failure throws `FsStatFailedError`. An older host's ambiguous wording is absent. */
async function currentDiskState(
  fs: RuntimeFs,
  path: string,
): Promise<Baseline> {
  try {
    const st = await fs.stat(path)
    return {
      kind: st.isDirectory() ? 'dir' : 'file',
      size: st.size,
      mtimeMs: st.mtimeMs ?? 0,
    }
  } catch (err) {
    if (isFsTransportFailure(err)) throw new FsUnavailableError(path, err)
    if (isFsNotFoundError(err)) return null
    throw new FsStatFailedError(path, err)
  }
}

/** True when a touched path's disk state diverged from its first-touch
 *  baseline: appeared, vanished, changed kind, or (for a file) changed size or
 *  mtime. Two directories are NOT a conflict on internal churn — only on the
 *  directory itself disappearing or turning into a file. */
function isConflict(baseline: Baseline, current: Baseline): boolean {
  if (baseline === null) return current !== null
  if (current === null) return true
  if (baseline.kind !== current.kind) return true
  if (baseline.kind === 'file') {
    return baseline.size !== current.size || baseline.mtimeMs !== current.mtimeMs
  }
  return false
}

/** Capture the before-image for one committed mutation (SafeCode snapshots).
 *  `mkdir` records nothing (an empty created dir surviving a revert is the
 *  documented limitation). A capture failure THROWS — "mutated but
 *  unsnapshotted" is the one state the safety net refuses to create. */
async function captureSnapshotForOp(
  opEntry: CommitOp,
  context: ToolCallContext,
  fs: RuntimeFs,
): Promise<void> {
  const recorder = context.options.fileSnapshotRecorder
  if (!recorder) return
  const turn = snapshotTurnForCall(context)
  const trackRemovalOrMutation = async (path: string): Promise<void> => {
    let isDirectory = false
    try {
      isDirectory = (await fs.stat(path)).isDirectory()
    } catch (err) {
      // A dead transport is not "absent" — rethrow so the commit reports
      // `unavailable` instead of misattributing it downstream.
      if (isFsTransportFailure(err)) throw err
      // A discriminated transient failure (EACCES/EBUSY/…) is not "absent"
      // either: swallowing it made a directory remove record a FILE-shaped
      // snapshot (a skipped placeholder — no per-file blobs) and the tree
      // then deleted unrecoverably. Rethrow;
      // only genuine not-found falls through to "the op below throws".
      if (!isFsNotFoundError(err)) throw err
    }
    if (isDirectory) await recorder.trackBeforeDirectoryRemoval(path, turn)
    else await recorder.trackBeforeMutation(path, turn)
  }
  try {
    switch (opEntry.op) {
      case 'writeFile':
        await recorder.trackBeforeMutation(opEntry.path, turn)
        break
      case 'remove':
        await trackRemovalOrMutation(opEntry.path)
        break
      case 'move':
        await trackRemovalOrMutation(opEntry.from)
        // The destination is created (or overwritten): record it so revert can
        // undo it. A moved DIRECTORY reappearing at the destination shares
        // mkdir's limitation — the dir itself survives a revert; its file
        // contents are restored at the source by the tree snapshot above.
        await recorder.trackBeforeMutation(opEntry.to, turn)
        break
      case 'mkdir':
        break
    }
  } catch (err) {
    // Preserve a transport failure's IDENTITY: rewrapping it as
    // OperationError would depend on the message surviving verbatim for the
    // execute-phase `isFsTransportFailure` check to classify the outcome as
    // `unavailable` rather than a misleading `partial`.
    if (isFsTransportFailure(err)) throw err
    throw fsError('OperationError', err instanceof Error ? err.message : String(err))
  }
}

/** Apply one recorded mutation to real disk. `writeFile` and `move` create the
 *  destination's missing parent directories (native recursive `mkdir`, as
 *  the write helpers do), since a deferred deep write never triggered the
 *  helper's own retry against the overlay. */
async function executeOpOnDisk(
  opEntry: CommitOp,
  fs: RuntimeFs,
): Promise<void> {
  switch (opEntry.op) {
    case 'writeFile': {
      try {
        await fs.writeFile(opEntry.path, opEntry.bytes)
      } catch (writeErr) {
        // Likely a missing parent → create it and retry once. If the parent
        // creation OR the retry fails, the original write error is the real
        // cause (the failure was NOT a missing parent) — surface it, not the
        // misleading mkdir/retry error. EXCEPT a transport death in the
        // fallback: infrastructure-failure identity must not be
        // overwritten by the earlier business error, or the outcome
        // misclassifies as `partial` instead of `unavailable`.
        try {
          await fs.mkdir(dirnameRuntimePath(opEntry.path))
          await fs.writeFile(opEntry.path, opEntry.bytes)
        } catch (fallbackErr) {
          if (isFsTransportFailure(fallbackErr)) throw fallbackErr
          throw writeErr
        }
      }
      return
    }
    case 'mkdir':
      await fs.mkdir(opEntry.path)
      return
    case 'remove': {
      let isDirectory = false
      try {
        isDirectory = (await fs.stat(opEntry.path)).isDirectory()
      } catch {
        // fall through — unlink/rm will surface the real failure
      }
      if (isDirectory) await fs.rm(opEntry.path, { recursive: true })
      else await fs.unlink(opEntry.path)
      return
    }
    case 'move': {
      const rename = fs.rename?.bind(fs)
      if (!rename) {
        // A move op is only ever recorded when rename existed at script time;
        // if it has vanished, fail this op honestly rather than silently skip.
        throw fsError('OperationError', 'Native move is not available at commit time.')
      }
      try {
        await rename(opEntry.from, opEntry.to)
      } catch (renameErr) {
        if (renameErr instanceof Error && renameErr.name === 'AlreadyExistsError') {
          throw renameErr
        }
        // Likely a missing destination parent → create it and retry once
        // (as fileHelpers.move's native fast path does). If that fails, the
        // original rename error was the real cause — surface it, not the mkdir
        // error. Same transport-identity carve-out as writeFile above.
        try {
          await fs.mkdir(dirnameRuntimePath(opEntry.to))
          await rename(opEntry.from, opEntry.to)
        } catch (fallbackErr) {
          if (isFsTransportFailure(fallbackErr)) throw fallbackErr
          throw renameErr
        }
      }
      return
    }
  }
}

/** The outcome of committing a script's recorded changes. */
export type CommitOutcome =
  /** `written`: the files whose content the commit created or replaced, a move's destination included. */
  | { status: 'ok'; committed: string[]; written: string[] }
  | { status: 'noop' }
  | { status: 'conflict'; paths: string[] }
  | { status: 'denied'; message: string; path: string }
  | { status: 'partial'; committed: string[]; written: string[]; failedPath: string; message: string }
  /** The session's filesystem bridge failed at the TRANSPORT layer (disposed
   *  runtime scope). `attempted: false` = the failure hit a gate/conflict
   *  check before any execute op was ISSUED, so the tree is certainly
   *  untouched. `attempted: true` = the failing request had already been
   *  emitted to the host, whose write/remove may have completed with only
   *  the response dropped (`AgentWorkerBridgeTransport.cancelGeneration`
   *  sweeps in-flight requests; there is no host-side cancel) — the headline
   *  must not claim the tree is untouched. */
  | { status: 'unavailable'; path: string; message: string; attempted: boolean }
  /** The commit re-stat failed with a DISCRIMINATED transient error (the
   *  host's EACCES/EBUSY/EUNKNOWN wire codes): the path's state could not be
   *  verified, so neither "absent" nor "changed on disk" would be honest.
   *  Nothing was written. */
  | { status: 'unverifiable'; path: string; message: string }

/**
 * Contract: apply a successful script's ops transactionally. 1) gate each touched
 * path once (any denial aborts, nothing written); 2) conflict-check against the
 * first-touch baselines (any change aborts); 3) replay the ops verbatim with
 * snapshots. Only a real disk failure interrupts, reported as partial.
 */
export async function commitOverlay(
  overlay: OverlayFs,
  context: ToolCallContext,
  invokingRow: Message,
): Promise<CommitOutcome> {
  if (!overlay.hasChanges()) return { status: 'noop' }
  const plan = overlay.getCommitPlan()
  const fs = fsForContext(context)

  // 1. Gate the distinct touched paths (one gate per path; op-aware plan mode).
  const granted = new Set<string>()
  for (const opEntry of plan.ops) {
    const paths = opEntry.op === 'move' ? [opEntry.from, opEntry.to] : [opEntry.path]
    for (const path of paths) {
      try {
        const outOfScope = await pathScopeDenial(path, 'write', context)
        if (outOfScope !== null) throw fsError('NotAllowedError', outOfScope)
        enforcePlanModeWrite(opEntry.op, path, context, WRITE_TOOL_ID)
        if (!granted.has(path)) {
          await gatePermission(path, false, WRITE_TOOL_ID, opEntry.op, context, invokingRow)
          await gateHook(path, WRITE_TOOL_ID, opEntry.op, context)
          granted.add(path)
        }
      } catch (err) {
        // A transport death during the gate itself (a PreToolUse hook or a
        // permission round-trip over the same bridge) is NOT a denial — the
        // model would read "denied" as user refusal and abandon the edit.
        // Nothing has been issued to the host at this point.
        if (isFsTransportFailure(err)) {
          return {
            status: 'unavailable',
            path,
            message: err instanceof Error ? err.message : String(err),
            attempted: false,
          }
        }
        return {
          status: 'denied',
          message: err instanceof Error ? err.message : String(err),
          path,
        }
      }
    }
  }

  // 2. Conflict check — every TOUCHED path (read or mutated), right before
  //    writing anything. Reads are included so a run whose output was derived
  //    from an input file that changed on disk mid-run is refused rather than
  //    committing stale-derived content.
  const conflicts: string[] = []
  // A transient re-stat failure must NOT end the scan: returning mid-loop would discard conflicts already
  // found on earlier paths — and 'conflict' is the conservative verdict
  // ("re-read then retry" is safe under both hypotheses, "retry the same
  // call" is only safe under one), so conflicts always win the outcome.
  let unverifiable: FsStatFailedError | null = null
  for (const { path, baseline } of overlay.getTouchedBaselines()) {
    let current: Baseline
    try {
      current = await currentDiskState(fs, path)
    } catch (err) {
      if (err instanceof FsUnavailableError) {
        // Dead transport, not a changed file — every remaining re-stat would
        // die on the same pipe, so ending the scan here loses nothing.
        // Report it as such so the model retries instead of hunting for
        // concurrent edits that never happened.
        return {
          status: 'unavailable',
          path: err.path,
          message: err.message,
          attempted: false,
        }
      }
      if (err instanceof FsStatFailedError) {
        // Discriminated transient failure (permission/lock/I/O) — the path's
        // state is UNKNOWN, which is neither "absent" nor "changed on disk".
        // Remember the first one and keep scanning: the bridge is alive, and
        // a real conflict on a later path must not be masked.
        unverifiable ??= err
        continue
      }
      throw err
    }
    if (isConflict(baseline, current)) conflicts.push(path)
  }
  if (conflicts.length > 0) return { status: 'conflict', paths: conflicts }
  if (unverifiable) {
    return {
      status: 'unverifiable',
      path: unverifiable.path,
      message: unverifiable.message,
    }
  }

  // 3. Execute verbatim, with snapshots. Only disk failure can interrupt now.
  const committed: string[] = []
  const written: string[] = []
  const fileRows = startCommitFileRows(context, fs, overlay, invokingRow)
  try {
  for (const opEntry of plan.ops) {
    if (context.cancelSource?.signal.aborted) {
      return {
        status: 'partial',
        committed,
        written,
        failedPath: commitOpPath(opEntry),
        message: 'Interrupted.',
      }
    }
    // Distinguishes a snapshot-phase failure (the target mutation was never
    // issued — the certain "nothing was written" headline applies) from an
    // execute-phase one (the request may have been emitted; hedge).
    let mutationIssued = false
    try {
      await captureSnapshotForOp(opEntry, context, fs)
      const beforeMutation = opEntry.op === 'mkdir' ? undefined : await captureWorkspaceMutation(context,
        opEntry.op === 'move' ? [opEntry.from, opEntry.to] : [opEntry.path])
      await fileRows.before(opEntry)
      mutationIssued = true
      await executeOpOnDisk(opEntry, fs)
      fileRows.landed(opEntry)
      if (opEntry.op === 'writeFile' || opEntry.op === 'move') written.push(commitOpPath(opEntry))
      if (opEntry.op !== 'mkdir') {
        await observeWorkspaceMutation(context,
          opEntry.op === 'move' ? 'move' : opEntry.op === 'remove' ? 'unlink' : 'write', beforeMutation)
      }
      committed.push(commitOpLabel(opEntry))
    } catch (err) {
      // A transport-dead failure before ANY op landed is the same honest
      // "bridge unavailable, retry" story as a failed conflict re-stat. Once
      // something HAS landed it must stay a `partial` — the model needs the
      // list of what reached disk, whatever the failure mechanism.
      if (committed.length === 0 && isFsTransportFailure(err)) {
        return {
          status: 'unavailable',
          path: commitOpPath(opEntry),
          message: err instanceof Error ? err.message : String(err),
          attempted: mutationIssued,
        }
      }
      return {
        status: 'partial',
        committed,
        written,
        failedPath: commitOpPath(opEntry),
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }
  return { status: 'ok', committed: [...granted], written: [...new Set(written)] }
  } finally {
    fileRows.flush()
  }
}

function commitOpPath(opEntry: CommitOp): string {
  return opEntry.op === 'move' ? opEntry.to : opEntry.path
}

function commitOpLabel(opEntry: CommitOp): string {
  return opEntry.op === 'move'
    ? `move ${opEntry.from} → ${opEntry.to}`
    : `${opEntry.op} ${opEntry.path}`
}

/** The model-facing headline for a commit that did not fully apply. */
export function commitFailureHeadline(outcome: CommitOutcome): string {
  switch (outcome.status) {
    case 'conflict':
      return (
        `SuperEdit did not save: ${outcome.paths.length} file(s) changed on disk ` +
        `while the script was running, so NONE of its changes were applied.\n` +
        outcome.paths.map(p => `  - ${p}`).join('\n') +
        `\nRe-read the changed file(s) and run SuperEdit again.`
      )
    case 'denied':
      return (
        `SuperEdit did not save: ${outcome.message} (${outcome.path}). ` +
        `No changes were applied.`
      )
    case 'partial':
      return (
        `SuperEdit failed partway through writing changes at ${outcome.failedPath}: ` +
        `${outcome.message}.\n` +
        (outcome.committed.length > 0
          ? `Applied before the failure:\n${outcome.committed.map(p => `  - ${p}`).join('\n')}`
          : 'No changes were applied before the failure.')
      )
    case 'unverifiable':
      return (
        `SuperEdit could not save: the state of ${outcome.path} could not ` +
        `be verified before writing (${outcome.message}). Nothing was ` +
        `written. This is a transient filesystem condition (permissions, a ` +
        `lock, or an I/O error); no concurrent edit was detected on the ` +
        `paths that could be checked, but ${outcome.path} itself was not ` +
        `checked. Resolve the condition or wait, re-read ${outcome.path} if ` +
        `its content matters, then retry the SuperEdit call.`
      )
    case 'unavailable':
      return (
        `SuperEdit could not save: this session's filesystem bridge is ` +
        `unavailable (${outcome.message}; first failing path ${outcome.path}). ` +
        (outcome.attempted
          ? `No changes are CONFIRMED written — the operation at ` +
            `${outcome.path} may or may not have reached disk before the ` +
            `transport died. The failure is the fs transport, not a ` +
            `concurrent edit. Re-read the affected file(s) if their current ` +
            `state matters, then retry the SuperEdit call; `
          : `No files were written — the failure is the session's fs ` +
            `transport, not a concurrent edit, so there is nothing to ` +
            `re-read. Retry the same SuperEdit call; `) +
        `if it keeps failing, fall back to another editing tool.`
      )
    default:
      return 'SuperEdit did not save.'
  }
}
