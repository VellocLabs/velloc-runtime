/**
 * Security: the script phase of SuperEdit's `workspace` facade: per-path containment,
 * plan-mode, permission and hook gates, and each primitive served from or recorded
 * into the OverlayFs. Nothing here writes to disk (F-21).
 */

import type { ModelReplyRow, Message } from '../../runtime/RuntimeTypes'
import type { ToolContract } from '../toolContract'
import type { ToolCallContext } from '../toolCallContext'
import { resolveToolByName } from '../toolContract'
import { checkToolThroughMods } from '../run/toolCheckThroughMods'
import { toolCheckApproverOf } from '../../mods/toolCallEvent'
import {
  buildFilePermissionContext,
  dialogRefusalMessage,
  pathScopeDenial,
  ruleCause,
} from '../run/toolPermissionGate'
import { nestedToolGatesOf } from '../run/toolLifecycleHooks'
import { dontAskRejectMessage } from '../../permissions/denialMessages'
import { confirmWithPermissionRequestHooks, permissionSuggestionsOf } from '../../lifecycleHooks/permissionRequestHooks'
import {
  fileAskSuggestions,
  vetFileRead,
  vetFileWrite,
  type FilePermissionContext,
} from '../../permissions/filesystemPermission'
import {
  isExactPlanFilePath,
  isUnderScratchpad,
  planModeRejectMessage,
} from '../../permissions/planMode'
import { planDocPath } from '../../utils/planFiles'
import { fsForContext, type RuntimeFs } from '../../utils/fs/runtimeFs'
import { assertUntrustedReadAllowed } from '../../permissions/untrustedReadBoundary'
import {
  dirnameRuntimePath,
  driveRootedPath,
  resolveRuntimePath,
} from '../../utils/runtimePaths'
import { type RunJsFsOp } from '../../browser/runJs/runJsProtocol'
import {
  OverlayFs,
  type OverlayDisk,
} from '../../browser/runJs/overlayFs'
import {
  READ_TOOL_ID,
  WRITE_TOOL_ID,
} from '../../prompting/fileToolNames'

// Monotonic counter so two concurrent same-name `ask` calls in the same
// millisecond get distinct toolUseIDs (the permission coordinator keys parked
// resolvers by approvalCallId; a collision would drop one and hang it).
let nestedConfirmSeq = 0

/** DOMException-named error for the `workspace` facade — the broker carries
 *  `.name` across the pipe and the facade rethrows it platform-shaped. */
export function fsError(name: string, message: string): Error {
  const err = new Error(message)
  err.name = name
  return err
}

const WORKSPACE_READ_OPS: ReadonlySet<RunJsFsOp> = new Set([
  'stat',
  'readdir',
  'readFile',
])

export function normSlash(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

// The whole run resolves its fs through `fsForContext(context)` — THIS
// session's fs (see toolkit/toolContract.ts), the module slot only for minimal/test contexts
// — so a sibling runtime's boot/teardown clobbering the shared slot — leaving
// it on a DISPOSED bridge transport ("Runtime scope was disposed.") — can no
// longer fail this session's read/commit or masquerade as a disk conflict.

/** Adapt the full `RuntimeFs` to the read-only surface the overlay reads
 *  through (misses, baselines, move enumeration). Commit EXECUTION uses the
 *  full fs directly — the overlay never writes. */
export function overlayDiskFromFs(fs: RuntimeFs): OverlayDisk {
  return {
    stat: path => fs.stat(path),
    readFileBytes: path => fs.readFileBytes(path),
    readdir: path => fs.readdir(path),
  }
}

/** Resolved, containment-checked absolute paths for one facade primitive, plus
 *  the gate flavour. Shared by the script phase (which gates reads and records
 *  mutations) and the commit phase (which gates + executes mutations). */
type ResolvedFsPaths = {
  resolved: string
  /** The move destination, absolute; null for every non-move op. */
  resolvedNew: string | null
  isRead: boolean
  gateToolName: string
}

/**
 * The directory a primitive is anchored at: the session cwd when the payload
 * names none. Security: on a drive-letter host a rooted path without a drive is
 * read as its drive path or refused, so the path that is gated is the path the
 * host writes.
 */
function handleRoot(value: unknown, context: ToolCallContext): string {
  const cwd = context.options.cwd
  if (typeof value !== 'string' || value.length === 0) return cwd
  const root = driveRootedPath(cwd, value)
  if (root === null) {
    throw fsError(
      'NotAllowedError',
      `Path names no drive: ${value}. Give the full path with its drive letter.`,
    )
  }
  return root
}

/**
 * Absolute normalized paths for `path`/`root` (and a move's `newPath`/`newRoot`).
 * Security: each must stay inside its handle and a move's destination outside its
 * source; defense-in-depth, as the permission pipeline gates the absolute path.
 */
function resolveFsPaths(
  op: RunJsFsOp,
  payload: Record<string, unknown>,
  context: ToolCallContext,
): ResolvedFsPaths {
  const rel = typeof payload.path === 'string' ? payload.path : ''
  const root = handleRoot(payload.root, context)
  const rootNorm = normSlash(root)
  const resolved = normSlash(resolveRuntimePath(root, rel))
  if (resolved !== rootNorm && !resolved.startsWith(`${rootNorm}/`)) {
    throw fsError('NotAllowedError', 'Path escapes its directory handle.')
  }

  let resolvedNew: string | null = null
  if (op === 'move') {
    const relNew = typeof payload.newPath === 'string' ? payload.newPath : ''
    const rootNew = handleRoot(payload.newRoot, context)
    const rootNewNorm = normSlash(rootNew)
    resolvedNew = normSlash(resolveRuntimePath(rootNew, relNew))
    if (resolvedNew !== rootNewNorm && !resolvedNew.startsWith(`${rootNewNorm}/`)) {
      throw fsError('NotAllowedError', 'Path escapes its directory handle.')
    }
    // Both sides are ABSOLUTE here, so a destination inside the source is
    // decidable even when the worker-side pre-check (fileHelpers.move) could
    // not compare the two spellings.
    if (resolvedNew === resolved || resolvedNew.startsWith(`${resolved}/`)) {
      throw fsError('InvalidModificationError', 'Cannot move a path into itself.')
    }
  }

  const isRead = WORKSPACE_READ_OPS.has(op)
  return {
    resolved,
    resolvedNew,
    isRead,
    gateToolName: isRead ? READ_TOOL_ID : WRITE_TOOL_ID,
  }
}

/**
 * Security: plan-mode gate for ONE write path. Only a `writeFile` to exactly the
 * plan file and a `mkdir` of exactly its parent pass; any other mutation is blocked.
 */
export function enforcePlanModeWrite(
  op: RunJsFsOp,
  resolved: string,
  context: ToolCallContext,
  gateToolName: string,
): void {
  const planModeContext = context.readAppState?.().permissionRules
  if (!planModeContext || planModeContext.mode !== 'plan') return
  const planFilePath = planDocPath(context)
  const isPlanFileOp =
    (op === 'writeFile' && isExactPlanFilePath(resolved, planFilePath)) ||
    (op === 'mkdir' &&
      isExactPlanFilePath(resolved, dirnameRuntimePath(planFilePath)))
  const scratchpadDir = context.options.sessionScratchpadDir
  const isScratchpadOp =
    scratchpadDir !== undefined && isUnderScratchpad(resolved, scratchpadDir)
  if (!isPlanFileOp && !isScratchpadOp) {
    throw fsError('NotAllowedError', planModeRejectMessage(gateToolName))
  }
}

/** The file pipeline's decision for one path under `filePermCtx`, and what a mod's `tool.check` leaves of it. */
async function judgePath(
  gated: string,
  isRead: boolean,
  gateToolName: string,
  op: RunJsFsOp,
  context: ToolCallContext,
  filePermCtx: FilePermissionContext,
) {
  const decision = isRead
    ? await vetFileRead(gateToolName, { file_path: gated }, filePermCtx)
    : await vetFileWrite(gateToolName, { file_path: gated }, filePermCtx)

  let behavior = decision.behavior
  let message = decision.message
  let isSafetyAsk = decision.verdictReason?.type === 'safetyCheck'
  let askedByMod = false
  // A mod hooking `tool.check` decides this path as it decides a direct
  // Read / Write call of it: the step is that tool's call, nested. A
  // path-safety ask stands whatever it answers (checkToolThroughMods). Not
  // for `stat`, the internal existence probe the PreToolUse layer skips too.
  const mods = context.options.mods
  if (op !== 'stat' && mods?.toolCheck && mods.hasToolCheckHooks?.() === true) {
    const input = { file_path: gated }
    const settled = await checkToolThroughMods({
      mods,
      tool: resolveToolByName(context.options.tools, gateToolName) ?? ({ name: gateToolName } as ToolContract),
      input,
      verdict:
        behavior === 'deny'
          ? { decision: 'deny', message: message ?? 'Permission denied.' }
          : behavior === 'ask'
            ? {
                decision: 'ask',
                requestedInput: input,
                ...(message !== undefined ? { message } : {}),
                safety: isSafetyAsk,
                resume: { stage: 'hook', ruleSet: undefined as never },
              }
            : { decision: 'allow', updatedInput: input, permissionResult: undefined },
      callRef: `runjs-workspace-${op}-check-${++nestedConfirmSeq}`,
      agentId: context.agentId ?? mods.agentId,
      approver: toolCheckApproverOf(context.readAppState?.().permissionRules),
      signal: context.cancelSource.signal,
      context: context.modCallContext,
    })
    behavior = settled.decision
    if (settled.decision === 'deny') message = settled.message
    if (settled.decision === 'ask') {
      message = settled.message
      isSafetyAsk = settled.safety
      askedByMod = settled.plugin !== undefined
    }
  }
  return { decision, behavior, message, isSafetyAsk, askedByMod }
}

/**
 * Run the filesystem permission pipeline for ONE resolved path — the same
 * `checkRead/WritePermissionForTool` a hosted Read/Write uses. Throws
 * `NotAllowedError` on a deny or an unanswered/declined ask. Absent
 * `getAppState` (minimal test contexts) → no gate beyond the caller's
 * containment assert, matching the main pipeline's unguarded read.
 */
export async function gatePermission(
  gated: string,
  isRead: boolean,
  gateToolName: string,
  op: RunJsFsOp,
  context: ToolCallContext,
  invokingRow: Message,
): Promise<void> {
  const planModeContext = context.readAppState?.().permissionRules
  if (!planModeContext) return

  const filePermCtx = buildFilePermissionContext(context, planModeContext)
  const { decision, behavior, message, isSafetyAsk, askedByMod } =
    await judgePath(gated, isRead, gateToolName, op, context, filePermCtx)
  if (behavior === 'deny') {
    throw fsError('NotAllowedError', message ?? 'Permission denied.')
  }
  // The existence probe asks nothing of its own: the read or write after it does (F-13).
  if (behavior !== 'ask' || op === 'stat') return

  const isBypass = planModeContext.mode === 'bypassPermissions'
  if (isBypass && !isSafetyAsk) return
  if (planModeContext.mode === 'dontAsk') {
    throw fsError('NotAllowedError', dontAskRejectMessage(gateToolName))
  }

  // No prompt can be shown (headless, or a sub-agent with no owner to relay
  // to): PermissionRequest hooks get their chance, then auto-deny — never park
  // a prompt no UI can answer (as ExecTool's nested executor does).
  if (planModeContext.suppressAsks) {
    const headless = await nestedToolGatesOf(context).headlessDecision(
      { name: gateToolName },
      { file_path: gated },
      `runjs-workspace-${op}-${++nestedConfirmSeq}`,
      context,
    )
    if (headless.behavior === 'deny') {
      throw fsError('NotAllowedError', headless.message)
    }
    return
  }

  const requestToolUseConfirm = context.requestToolUseConfirm
  if (!requestToolUseConfirm) {
    throw fsError(
      'NotAllowedError',
      `Permission required for ${gated}, and no confirmation surface exists in this session.`,
    )
  }
  // Surface the specific path-safety reason so the banner can offer the right
  // affordance (e.g. an "Allow this folder" button for outside-workspace),
  // same derivation as the main pipeline.
  const pathSafetyReason =
    isSafetyAsk && decision.verdictReason?.type === 'safetyCheck'
      ? (decision.verdictReason.reason as
          | 'sensitive-path'
          | 'outside-workspace'
          | 'suspicious-path'
          | undefined)
      : isRead && decision.verdictReason?.type === 'workingDir'
        ? ('outside-read' as const)
        : undefined
  const directory =
    pathSafetyReason === 'outside-workspace' || pathSafetyReason === 'outside-read'
      ? dirnameRuntimePath(gated)
      : undefined
  const suggestions = fileAskSuggestions(gated, isRead ? 'read' : 'write', decision.verdictReason?.type, filePermCtx)
  // Security: a rule change answers the pipeline's plain ask only, never a safety ask or a mod's (F-13).
  const recheck =
    decision.behavior === 'ask' && !isSafetyAsk && !askedByMod
      ? {
          judgedUnder: planModeContext,
          allowedNow: async () => {
            const rules = context.readAppState().permissionRules
            if (rules.mode === 'plan') return false
            const now = buildFilePermissionContext(context, rules)
            return (await judgePath(gated, isRead, gateToolName, op, context, now)).behavior === 'allow'
          },
        }
      : undefined
  // PermissionRequest hooks run beside the dialog, as on the main pipeline.
  const resolution = await confirmWithPermissionRequestHooks(
    requestToolUseConfirm,
    {
      assistantMessage: invokingRow as ModelReplyRow,
      toolName: gateToolName,
      description: `workspace ${op}`,
      input: { file_path: gated },
      approvalCallId: `runjs-workspace-${op}-${++nestedConfirmSeq}-${Date.now()}`,
      permissionResult: {
        behavior: 'ask',
        message,
        updatedInput: { file_path: gated },
        // The gate tool's own rule settles the pipeline's plain ask; none settles a safety ask, an
        // ask rule's, or a mod's ask over the pipeline's allow (F-13).
        ...(isSafetyAsk || decision.behavior !== 'ask' || decision.verdictReason?.type === 'rule'
          ? { allowRulesOffered: false as const }
          : { suggestedRule: gateToolName }),
        reason: pathSafetyReason,
        ...(decision.verdictReason?.type === 'rule'
          ? { causes: [ruleCause(decision.verdictReason.rule, decision.verdictReason.source)] }
          : {}),
        directory,
        suggestions,
      },
      askedAtMs: Date.now(),
    },
    context,
    permissionSuggestionsOf({ suggestions }),
    recheck ? { recheck } : undefined,
  )
  if (resolution.behavior !== 'allow') {
    throw fsError('NotAllowedError', `${gated}: ${dialogRefusalMessage(gateToolName, resolution)}`)
  }
}

/**
 * Fire the blocking PreToolUse hook layer for ONE path, keyed on the gate tool
 * (Read/Write) — a `Write` matcher hook is not bypassable via `workspace`.
 * SKIPPED for `stat`, which is only ever an internal existence probe during
 * handle resolution (gating it would fire a Read hook on every getFileHandle).
 * Throws `NotAllowedError` when a hook blocks.
 */
export async function gateHook(
  gated: string,
  gateToolName: string,
  op: RunJsFsOp,
  context: ToolCallContext,
): Promise<void> {
  if (op === 'stat') return
  const preHook = await nestedToolGatesOf(context).preHooks(
    gateToolName,
    { file_path: gated },
    `runjs-workspace-${op}-${++nestedConfirmSeq}`,
    context,
  )
  if (preHook.blocked) {
    throw fsError('NotAllowedError', `Hook blocked: ${preHook.message}`)
  }
}

// ── script phase: reads served from the overlay, mutations recorded ──────────

/**
 * One `workspace` primitive DURING the script. Every path, both ends of a
 * move, must pass the per-path scope first. Reads are permission-gated (and
 * hook-gated, except `stat`) and served from the overlay; mutations are only
 * recorded. A `move` without native `fs.rename` throws `NotSupportedError`.
 */
export async function handleScriptFsOp(
  overlay: OverlayFs,
  op: RunJsFsOp,
  payload: Record<string, unknown>,
  context: ToolCallContext,
  invokingRow: Message,
): Promise<unknown> {
  const { resolved, resolvedNew, isRead, gateToolName } = resolveFsPaths(
    op,
    payload,
    context,
  )

  // Untrusted-provider read boundary — the second (and last) chokepoint. Every
  // facade primitive resolves its paths here, reads and mutations alike, so
  // one check covers both the script phase and the commit that replays it.
  //
  // A DENIAL, not an ask. There is no user-approval path for a session on a
  // relay: the prompt would be raised by text the untrusted model wrote, which
  // makes "the user approved it" a thing that model can arrange.
  if (context.options.untrustedReadRoot) {
    for (const candidate of [resolved, resolvedNew]) {
      if (!candidate) continue
      const verdict = await assertUntrustedReadAllowed(
        candidate,
        context,
        fsForContext(context),
      )
      if (!verdict.ok) {
        throw fsError(
          'NotAllowedError',
          `${verdict.reason}. This session may only access files under ${context.options.untrustedReadRoot}.`,
        )
      }
    }
  }

  // Security: the per-path scope covers every op and both ends of a move, so
  // the overlay never serves, lists or probes a path outside it. A move
  // source or removal target is read and changed; a destination is written.
  const scopeChecks: Array<[string | null | undefined, 'read' | 'write']> = isRead
    ? [[resolved, 'read']]
    : op === 'move' || op === 'remove'
      ? [[resolved, 'read'], [resolved, 'write'], [resolvedNew, 'write']]
      : [[resolved, 'write']]
  for (const [candidate, access] of scopeChecks) {
    if (!candidate) continue
    const outOfScope = await pathScopeDenial(candidate, access, context)
    if (outOfScope !== null) throw fsError('NotAllowedError', outOfScope)
  }

  if (isRead) {
    await gatePermission(resolved, true, gateToolName, op, context, invokingRow)
    await gateHook(resolved, gateToolName, op, context)
    switch (op) {
      case 'stat':
        return overlay.statForScript(resolved)
      case 'readdir':
        return overlay.readdirForScript(resolved)
      case 'readFile':
        return overlay.readFileForScript(resolved)
    }
  }

  // Mutation: record only. No permission gate, no snapshot, no disk write here.
  switch (op) {
    case 'writeFile': {
      const bytes =
        payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(0)
      await overlay.recordWrite(resolved, bytes)
      return null
    }
    case 'mkdir':
      await overlay.recordMkdir(resolved)
      return null
    case 'remove':
      await overlay.recordRemove(resolved)
      return null
    case 'move': {
      if (!fsForContext(context).rename) {
        // Older host / non-native fs impl: surface the same signal an old host
        // does, so fileHelpers.move falls back to copy+delete (recorded as
        // ordinary writeFile/remove primitives).
        throw fsError('NotSupportedError', 'Native move is not supported by this host.')
      }
      await overlay.recordMove(resolved, resolvedNew!)
      return null
    }
    default:
      throw fsError('NotSupportedError', `Unknown workspace op: ${String(op)}`)
  }
}
