/**
 * Security: SuperEdit runs a model-supplied script (inline `code` or a local `path`)
 * in a per-call hardened DedicatedWorker: no network, no process, no nested worker,
 * no tool proxy; the permission-gated `workspace` facade is its only I/O. Writes are
 * recorded into an OverlayFs and applied by `commitOverlay` only when the script
 * succeeds; a thrown script leaves disk untouched (F-21).
 */

import type { ModelReplyRow, Message } from '../../runtime/RuntimeTypes'
import type { PermissionDecider } from '../permissionVerdict'
import type { ToolContract, InputCheck } from '../toolContract'
import type { ToolCallContext } from '../toolCallContext'
import { declareTool } from '../toolContract'
import { pathScopeDenial } from '../run/toolPermissionGate'
import { fsForContext } from '../../utils/fs/runtimeFs'
import {
  assertUntrustedReadAllowed,
  untrustedReadDeniedMessage,
} from '../../permissions/untrustedReadBoundary'
import { isFsTransportFailure } from '../../utils/fsTransportFailure'
import { resolveRuntimePath } from '../../utils/runtimePaths'
import { isRunJsAvailable, runJs, RunJsFailure } from '../../browser/runJs/RunJsBroker'
import {
  SUPER_EDIT_TOOL_NAME,
  type RunJsLogLine,
} from '../../browser/runJs/runJsProtocol'
import { OverlayFs } from '../../browser/runJs/overlayFs'
import {
  notifyRunJsFinished,
  notifyRunJsStarted,
} from '../../backgroundTasks/sideTaskSink'
import {
  handleScriptFsOp,
  normSlash,
  overlayDiskFromFs,
} from './superEditWorkspaceAccess'
import { commitFailureHeadline, commitOverlay } from './superEditCommit'

export type SuperEditInput = {
  code?: string
  path?: string
  /** Data values exposed to the script as its `inputs` object. The separation
   *  is the point: `code` is LOGIC and is parsed as JavaScript; `inputs` is
   *  DATA and travels to the worker by structured clone, handed to the script
   *  as a runtime value — so file content, find/replace blocks, and other
   *  large text land verbatim no matter what backticks / quotes / backslashes
   *  / `${}` they contain. This kills the recurring failure mode of models
   *  embedding documents inside JS string literals and tripping the parser
   *  ("Unexpected identifier", "Invalid or unexpected token"). */
  inputs?: Record<string, unknown>
  /** Brief user-facing description of what this run will do (shown on the
   *  tool-call card). Not passed to the script. */
  description?: string
  /** Execution timeout in SECONDS (1–600, default 30). The clock PAUSES while
   *  the script is blocked on a `workspace` filesystem call — so a permission
   *  prompt the user has not answered yet never trips it (see RunJsBroker's
   *  pause-during-nested-call). */
  timeoutSec?: number
}

export type SuperEditOutput = string

const DEFAULT_TIMEOUT_SEC = 30
const MIN_TIMEOUT_SEC = 1
const MAX_TIMEOUT_SEC = 600

/** Clamp `timeoutSec` (seconds) to [1, 600] and return the broker's timeout in
 *  MILLISECONDS. Absent/invalid → the 30s default. */
function clampTimeoutMs(seconds: unknown): number {
  const s =
    typeof seconds === 'number' && Number.isFinite(seconds)
      ? seconds
      : DEFAULT_TIMEOUT_SEC
  return Math.max(MIN_TIMEOUT_SEC, Math.min(MAX_TIMEOUT_SEC, Math.floor(s))) * 1000
}

/** Strict-mode tool calls (`inputJSONSchemaStrict` below) send every declared
 *  property, so an unset optional field arrives as explicit `null` rather
 *  than being omitted — the schema marks those fields `type: [..., "null"]`
 *  for exactly this reason. Treat `null` the same as "not provided" at the
 *  single boundary both `validateInput` and `call` go through, so the rest
 *  of this file keeps its plain `?:` optionality checks (`!== undefined`)
 *  correct for both strict and non-strict callers. */
function normalizeInput(input: SuperEditInput): SuperEditInput {
  return {
    code: input.code ?? undefined,
    path: input.path ?? undefined,
    inputs: input.inputs ?? undefined,
    description: input.description ?? undefined,
    timeoutSec: input.timeoutSec ?? undefined,
  }
}

async function checkInput(
  rawInput: SuperEditInput,
  _context: ToolCallContext,
): Promise<InputCheck> {
  const input = normalizeInput(rawInput)
  const hasCode = typeof input.code === 'string' && input.code.length > 0
  const hasPath = typeof input.path === 'string' && input.path.trim().length > 0
  if (!hasCode && !hasPath) {
    return {
      result: false,
      message: 'Provide either `code` (inline JavaScript) or `path` (a file to run).',
      errorCode: 1,
    }
  }
  if (hasCode && hasPath) {
    return {
      result: false,
      message: 'Provide only one of `code` or `path`, not both.',
      errorCode: 2,
    }
  }
  if (
    input.timeoutSec !== undefined &&
    (typeof input.timeoutSec !== 'number' || !Number.isFinite(input.timeoutSec))
  ) {
    return {
      result: false,
      message: '`timeoutSec` must be a number when provided.',
      errorCode: 3,
    }
  }
  if (
    input.inputs !== undefined &&
    (typeof input.inputs !== 'object' ||
      input.inputs === null ||
      Array.isArray(input.inputs))
  ) {
    return {
      result: false,
      message:
        '`inputs` must be a plain object mapping names to data values ' +
        '(e.g. {"content": "..."}) when provided.',
      errorCode: 4,
    }
  }
  return { result: true }
}

/** Characters of a ONE-LINE script quoted back to the model. Wide enough to
 *  carry a whole statement, narrow enough that a long one-line script cannot
 *  flood the tool result with source the model already wrote. Multi-line
 *  scripts are quoted whole and never consult this. */
const SOURCE_SNIPPET_MAX = 120

/** Characters of that window placed BEFORE the failing column. V8 reports the
 *  column of the failing token — the `split` of `inputs.body.split(...)` — so a
 *  window that STARTED at the column would cut off the receiver the error is
 *  actually about. */
const SOURCE_SNIPPET_LEAD = 40

/**
 * The location block for a failed run: coordinates plus the quoted source. Only a
 * one-line script past `SOURCE_SNIPPET_MAX` is windowed around the column.
 */
export function formatScriptLocation(
  code: string,
  location: { line: number; column: number },
): string {
  const head = `(script line ${location.line}:${location.column})`
  const raw = code.split('\n')[location.line - 1]
  if (raw === undefined) return head
  const src = raw.replace(/\r$/, '')
  // Trailing newlines do not make a one-line script a two-line one. Checked on
  // `code`, not on the line: a long line 1 of a MULTI-line script is still the
  // model's own layout, and `line` locates it.
  const oneLineScript = !code.replace(/(\r?\n)+$/, '').includes('\n')
  if (!oneLineScript || src.length <= SOURCE_SNIPPET_MAX) {
    return `${head}\n> ${src}`
  }
  // Clamped into the line: V8 can report a column one past the end, and an
  // empty window would be worse than a slightly shifted one. The label reports
  // where the window ACTUALLY starts, not the raw column.
  const errorAt = Math.min(Math.max(location.column - 1, 0), src.length - 1)
  const start = Math.max(errorAt - SOURCE_SNIPPET_LEAD, 0)
  const snippet = src.slice(start, start + SOURCE_SNIPPET_MAX)
  const cut = start + snippet.length < src.length ? '\u2026' : ''
  return `${head}\n\nSource from column ${start + 1}:\n> ${snippet}${cut}`
}

function renderShellResult(result: string | null, logs: RunJsLogLine[]): string {
  const parts: string[] = []
  if (result !== null) {
    parts.push(result)
  }
  if (logs.length > 0) {
    const rendered = logs
      .map(line => `[${line.level}] ${line.text}`)
      .join('\n')
    parts.push(`--- console (${logs.length}) ---\n${rendered}`)
  }
  return parts.length > 0 ? parts.join('\n\n') : '(SuperEdit completed with no output)'
}

/**
 * The tool CALL id of this SuperEdit invocation, which becomes the `local_js` task
 * id; '' when unresolved (the run still executes, just not as a task).
 */
/** Value equality for two `inputs` objects (stringify; a throw degrades to reference). */
function sameInputsValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  } catch {
    return false
  }
}

function findSuperEditToolCallId(invokingRow: Message, input: SuperEditInput): string {
  const content = (invokingRow as ModelReplyRow)?.message?.content
  if (!Array.isArray(content)) return ''
  // Pass 1: collect the SuperEdit parts. The overwhelmingly common single-call
  // message resolves here without comparing anything — in particular without
  // stringifying a potentially large `inputs` payload.
  const runJsParts: Array<{ id: string; args: SuperEditInput | undefined }> = []
  for (const part of content) {
    const rec =
      part && typeof part === 'object'
        ? (part as Record<string, unknown>)
        : null
    if (!rec) continue
    const name = typeof rec.name === 'string' ? rec.name : rec.toolName
    if (name !== SUPER_EDIT_TOOL_NAME) continue
    const id = typeof rec.id === 'string' ? rec.id : rec.toolCallId
    if (typeof id !== 'string' || id.length === 0) continue
    runJsParts.push({ id, args: (rec.args ?? rec.input) as SuperEditInput | undefined })
  }
  if (runJsParts.length === 1) return runJsParts[0]!.id
  // Pass 2 (multi-call message only): match on every arg field. `inputs`
  // participates because the code/data split makes IDENTICAL generic code
  // (and often no description) the expected shape across two same-message
  // calls — without it both would resolve to one id and clobber each other's
  // drawer task. The `inputs` deep-compare is the LAST clause so it runs only
  // when the cheap scalar fields already agree; first match wins. Both sides
  // come from the same JSON parse, so stringify equality is stable here.
  for (const { id, args } of runJsParts) {
    if (
      args &&
      args.code === input.code &&
      args.path === input.path &&
      args.description === input.description &&
      args.timeoutSec === input.timeoutSec &&
      sameInputsValue(args.inputs, input.inputs)
    ) {
      return id
    }
  }
  return runJsParts[0]?.id || ''
}

/** Guidance for a script that did not PARSE: names `inputs` (the usual cause is a
 *  document pasted into a JS string literal) and admits an ordinary typo. */
function parseFailureGuidance(input: SuperEditInput): string {
  const usedInputs = Object.keys(input.inputs ?? {}).length > 0
  const move =
    'Move that text into `inputs` and read it back as `inputs.<name>` — an ' +
    '`inputs` value is runtime data, never parsed as JavaScript, so quotes, ' +
    'backticks, backslashes and `${...}` inside it cannot break the script.'
  const fallback =
    ' If the script embeds no such text, this is an ordinary syntax error — ' +
    'fix it and retry.'
  if (usedInputs) {
    return (
      'The script did not parse. Any text still embedded in the script as a ' +
      'string literal is the likely cause. ' +
      move +
      fallback
    )
  }
  return (
    'The script did not parse, and this call sent no `inputs`. If the script ' +
    'embeds file content, multiline text, or a find/replace block, that is ' +
    'the likely cause. ' +
    move +
    ' Example: { "inputs": { "body": "..." }, "code": "await ' +
    'writeTextFile(path, inputs.body)" }.' +
    fallback
  )
}

async function call(
  rawInput: SuperEditInput,
  context: ToolCallContext,
  _canUseTool: PermissionDecider,
  invokingRow: Message,
): Promise<{ data: SuperEditOutput; isError?: boolean; writtenPaths?: string[] }> {
  const input = normalizeInput(rawInput)
  if (!isRunJsAvailable()) {
    return {
      data: 'SuperEdit is unavailable: no execution worker is attached (the app UI must be open).',
      isError: true,
    }
  }

  // Surface this run as a `local_js` (Super Edit worker) background task so the
  // conversation card can be a compact jump link and the script source + result
  // load lazily in the drawer detail. Keyed by the tool call id. Best-effort:
  // outside the SharedWorker manager (mock host / tests) the sink is a no-op.
  const callId = findSuperEditToolCallId(invokingRow, rawInput)
  const startedAt = Date.now()
  const spawnerSessionId = context.options.sessionId
  const inlineCode = typeof input.code === 'string' && input.code.length > 0
  const emitFinish = (
    status: 'success' | 'error' | 'stopped',
    resultText: string,
  ): void => {
    if (!callId) return
    notifyRunJsFinished({ callId, status, resultText, finishedAt: Date.now() })
  }
  const emitStart = (code: string): void => {
    if (!callId) return
    notifyRunJsStarted({
      callId,
      spawnerSessionId,
      description: input.description,
      code,
      path: input.path,
      // The data payload the code/data split moves OUT of `code` — without
      // this the drawer would show a one-line generic script and the written
      // content would be reviewable nowhere in the product.
      inputs: input.inputs,
      timeoutSec: input.timeoutSec,
      inlineCode,
      startedAt,
    })
  }

  let code = input.code
  if (!code && input.path) {
    const fullPath = resolveRuntimePath(context.options.cwd, input.path)
    // The script FILE is a read like any other: an untrusted child may run a
    // script only from inside its read root, a chat session only from inside
    // its confined roots. Its output, its parse/runtime
    // error text (which quotes the source) and found/not-found would
    // otherwise disclose any file on the disk. Checked before the read, and
    // the check failing is a denial too — fail closed.
    let denied: string | null = null
    try {
      const verdict = await assertUntrustedReadAllowed(
        fullPath,
        context,
        fsForContext(context),
      )
      if (!verdict.ok) {
        denied = untrustedReadDeniedMessage(
          verdict,
          context.options.untrustedReadRoot,
        )
      } else {
        denied = await pathScopeDenial(fullPath, 'read', context)
      }
    } catch (err) {
      denied = untrustedReadDeniedMessage(
        {
          reason: `the script path could not be checked (${
            err instanceof Error ? err.message : String(err)
          })`,
        },
        context.options.untrustedReadRoot,
      )
    }
    if (denied !== null) {
      emitStart('')
      emitFinish('error', denied)
      return { data: denied, isError: true }
    }
    try {
      code = await fsForContext(context).readFile(fullPath, { encoding: 'utf-8' })
    } catch (err) {
      // A transport-dead read is not a bad path — say so, or the model
      // "fixes" a path that was never wrong.
      const message = isFsTransportFailure(err)
        ? `SuperEdit could not run: this session's filesystem bridge is ` +
          `unavailable (${err instanceof Error ? err.message : String(err)}). ` +
          `This is not a problem with ${input.path}. Retry the same call; ` +
          `if it keeps failing, fall back to another editing tool.`
        : `SuperEdit could not read ${input.path}: ${
            err instanceof Error ? err.message : String(err)
          }`
      // Register + finish so the failure is inspectable in the drawer.
      emitStart('')
      emitFinish('error', message)
      return { data: message, isError: true }
    }
  }
  if (!code) {
    return { data: 'SuperEdit: no code to run.', isError: true }
  }

  emitStart(code)

  const cwdSegments = normSlash(context.options.cwd).split('/')
  const workspaceName = cwdSegments[cwdSegments.length - 1] || 'workspace'

  // Everything the script mutates is buffered here; disk stays pristine until
  // `commitOverlay` succeeds. A thrown script discards the overlay unapplied.
  const overlay = new OverlayFs(overlayDiskFromFs(fsForContext(context)))

  try {
    const { result, logs } = await runJs({
      code,
      timeoutMs: clampTimeoutMs(input.timeoutSec),
      workspaceName,
      // Normalized HERE so the documented "`inputs` is {} when omitted"
      // contract holds at the tool boundary, not as a downstream courtesy
      // (the worker still defaults defensively for older callers).
      inputs: input.inputs ?? {},
      signal: context.cancelSource?.signal,
      onFsCall: (op, payload) =>
        handleScriptFsOp(overlay, op, payload, context, invokingRow),
    })

    // The script completed — NOTHING has touched disk yet. Commit the
    // buffered changes.
    const outcome = await commitOverlay(overlay, context, invokingRow)
    if (outcome.status === 'ok' || outcome.status === 'noop') {
      const data = renderShellResult(result, logs)
      emitFinish('success', data)
      return outcome.status === 'ok' && outcome.written.length > 0
        ? { data, writtenPaths: outcome.written }
        : { data }
    }
    // If the commit did not finish because the turn was ABORTED (a Stop during
    // the commit-phase permission prompt or mid-execute), propagate the
    // interrupt rather than recording a completed error result — same contract
    // as the script-phase catch below (commitOverlay downgrades an abort to a
    // `partial`/`denied` outcome, so the check has to live here, not only in
    // the catch).
    if (context.cancelSource?.signal.aborted) {
      emitFinish('stopped', 'SuperEdit was interrupted.')
      throw new Error('SuperEdit was interrupted.')
    }
    // Commit refused (conflict / permission / hook) or failed partway. Surface
    // it as an ERROR result that still carries the script's console output, so
    // the model sees how far it got and exactly why the save did not land.
    const headline = commitFailureHeadline(outcome)
    const body = result !== null ? `${headline}\n\n${result}` : headline
    const data = renderShellResult(body, logs)
    emitFinish('error', data)
    return outcome.status === 'partial' && outcome.written.length > 0
      ? { data, isError: true, writtenPaths: outcome.written }
      : { data, isError: true }
  } catch (err) {
    // Propagate an interrupt so the turn unwinds as aborted rather than
    // recording a completed tool result (PageReadTool rethrows AbortError the
    // same way). The overlay is discarded unapplied — no partial edit on disk.
    if (context.cancelSource?.signal.aborted) {
      emitFinish('stopped', 'SuperEdit was interrupted.')
      throw err
    }
    // Other broker rejections (script throw, timeout, worker error) surface as
    // an ERROR result — WITH the console lines streamed before the failure, so
    // the model can see how far its script got. Because writes were deferred,
    // the throw rolled everything back: disk is exactly as the run found it.
    const message = err instanceof Error ? err.message : String(err)
    const logs = err instanceof RunJsFailure ? err.logs : []
    // A transport death DURING the script (the overlay's reads/baselines ride
    // the same bridge) reaches here as a script throw. Framing it as
    // "SuperEdit error … (script line N)" sends the model rewriting a script
    // that was never wrong — give it the same honest bridge-down story the
    // commit phase reports. Script-phase writes were only buffered, so
    // "nothing was written" is exact here.
    if (isFsTransportFailure(err)) {
      const data = renderShellResult(
        `SuperEdit could not run: this session's filesystem bridge is ` +
          `unavailable (${message}). The script did not complete and no ` +
          `files were changed (script writes are buffered until commit) — ` +
          `this is not a script or path problem. Retry the same SuperEdit ` +
          `call; if it keeps failing, fall back to another editing tool.`,
        logs,
      )
      emitFinish('error', data)
      return { data, isError: true }
    }
    // Script-relative location (adjusted worker-side) + the source it points
    // at, quoted from the code we still hold — so the model fixes the line
    // instead of guessing where its script died. The location gets its OWN
    // line: helper messages carry a path and a cause and run long, and a
    // coordinate appended after all of that is a coordinate nobody reads.
    // Absent (older path, timeout, worker crash, unparseable stack) → the
    // plain message, as before.
    const location = err instanceof RunJsFailure ? err.location : undefined
    const headline = location
      ? `SuperEdit error: ${message}\n${formatScriptLocation(code, location)}`
      : `SuperEdit error: ${message}`
    // A script that never parsed is the ONE failure the code/data split exists
    // to prevent, and the engine's message for it names a token, never the
    // fix. Gated on the worker's parse-phase flag, NOT on the error name: a
    // SyntaxError thrown while the script RUNS (`JSON.parse` on bad data, an
    // unbalanced `new RegExp`) is a runtime throw `inputs` would not have
    // prevented, and is left exactly as it was.
    const guidance =
      err instanceof RunJsFailure && err.scriptParseFailed
        ? `\n\n${parseFailureGuidance(input)}`
        : ''
    const data = renderShellResult(`${headline}${guidance}`, logs)
    emitFinish('error', data)
    return { data, isError: true }
  }
}

// The script API is documented only here, the wire description; the `code`/`path`
// schema fields stay one-liners pointing back to it.
export const SUPER_EDIT_TOOL_DESCRIPTION = [
  'Make programmable workspace changes using JavaScript in a restricted worker.',
  '',
  'Use it for precise or multi-file edits, file creation, deletion, moves, and other known workspace changes. It may read files to compute edits, but cannot run commands, scripts, or external programs. Use search/read tools first when you still need to explore.',
  '',
  'The script is an async function body: `await` and `return` work, `console.*` is captured, and the return value is reported. Provide source with `code` or a local script file with `path`. Errors include script location and source context when available.',
  '',
  'KEEP CODE AND DATA SEPARATE: put file content, multiline text, find/replace blocks, and other large strings in `inputs`, then read them as `inputs.<name>`. `inputs` values are runtime data, not JavaScript source, so quotes, backticks, backslashes, and `${...}` cannot break parsing. Do not reconstruct large data inside `code`; small control literals are fine.',
  '',
  'Example: { "inputs": { "path": "README.md", "find": "old text...", "replace": "new text..." }, "code": "await replaceTextFile(inputs.path, inputs.find, inputs.replace)" }',
  '',
  'Workspace mutations are BUFFERED until the script succeeds. If the script throws or permission/conflict checks fail, nothing is written. If files changed externally during the run, the save is rejected. A commit-time filesystem failure may still leave a partial commit; SuperEdit reports what landed.',
  '',
  '```ts',
  `// Preferred helpers for normal file I/O. Relative and absolute paths are
// supported; '/' and '\\' work as separators; '..' is rejected.
// Writes create missing parent directories.
function readTextFile(path: string): Promise<string>
function writeTextFile(path: string, text: string): Promise<void>

// Literal-text edit — prefer over read → replace → write. \`find\` and
// \`replace\` are literal text, never patterns. Matches exactly, with a
// conservative LF↔CRLF fallback for consistently formatted files; fallback
// replacements keep the file's line endings. Requires exactly one match
// unless { all: true }; throws NotFoundError or AmbiguousMatchError
// otherwise. Returns the replacement count.
function replaceTextFile(path: string, find: string, replace: string, options?: { all?: boolean }): Promise<number>

// Binary or non-UTF-8 file access.
function readFileBytes(path: string): Promise<Uint8Array>
function writeFileBytes(path: string, bytes: Uint8Array | ArrayBuffer | ArrayBufferView): Promise<void>

// Move or rename a file or directory; throws AlreadyExistsError rather
// than overwriting an existing destination.
function move(path: string, newPath: string): Promise<void>

// Runtime data supplied through this call's \`inputs\` field ({} when omitted).
const inputs: Record<string, unknown>

// File System Access API for advanced operations not covered above,
// such as listing, deletion, and streams.
const workspace: FileSystemDirectoryHandle

// Open an absolute directory directly; access remains permission-gated.
function getDirectory(absPath: string): Promise<FileSystemDirectoryHandle>`,
  '```',
  '',
  'Text helpers require valid UTF-8 (EncodingError otherwise) and do not normalize newlines, whitespace, Unicode, or BOMs; use the byte helpers for other encodings.',
  '',
  'All workspace access uses the same permission checks as Read/Write tools.',
  '',
  'Prefer SuperEdit when several known operations can be composed mechanically in one run. If you need to inspect a result before deciding what to do next, use a direct tool instead.',
  '',
  'Environment: ECMAScript and Worker APIs only — no DOM, Node.js, shell, interpreters, network, process execution, persistent storage, importScripts, or nested Workers. These workspace-backed APIs are the only I/O. `SuperEdit` cannot call itself.',
].join('\n')

export const SuperEditTool: ToolContract<SuperEditInput, SuperEditOutput> = declareTool({
  name: SUPER_EDIT_TOOL_NAME,
  discoveryHint: 'make programmable multi-file workspace edits with a scripted editor',
  argsSchema: {
    type: 'object',
    properties: {
      // The API these two run against is documented ONCE, in the tool
      // description (SUPER_EDIT_TOOL_DESCRIPTION) — repeating it here is how the
      // two copies drift apart.
      code: {
        type: 'string',
        description:
          'JavaScript to execute, using the script API given in this tool’s ' +
          'description. Provide this OR `path`.',
      },
      path: {
        type: 'string',
        description:
          'Path to a local JavaScript file to run instead of inline `code` ' +
          '(workspace-relative or absolute). Provide this OR `code`.',
      },
      inputs: {
        type: 'object',
        description:
          'Data values the script reads as `inputs.<name>`. Put file ' +
          'content, multiline text, and find/replace strings HERE — they ' +
          'are handed to the script as runtime values, never parsed as ' +
          'JavaScript, so no JavaScript string escaping or double-escaping ' +
          'is needed. Keep `code` for logic.',
      },
      description: {
        type: 'string',
        description: 'Brief user-facing description of what this run will do.',
      },
      timeoutSec: {
        type: 'number',
        minimum: MIN_TIMEOUT_SEC,
        maximum: MAX_TIMEOUT_SEC,
        default: DEFAULT_TIMEOUT_SEC,
        description:
          'Execution timeout in seconds. The clock pauses while the script is ' +
          'blocked on a filesystem call, so a permission prompt awaiting an ' +
          'answer never trips it.',
      },
    },
    // `inputs` is REQUIRED, and it is the only field that is. Not because a
    // script must carry data — `{}` is valid and is exactly what an omitted
    // one normalized to — but because an OPTIONAL field is one a model can
    // decline to think about. The code/data split only pays off if the data
    // channel is considered on every call, and a required field is considered
    // during GENERATION, where the tool description is only ever read.
    // `code`/`path` stay out: their either-or rule is not expressible in JSON
    // Schema `required`, and `validateInput` owns it.
    required: ['inputs'],
    additionalProperties: false,
  },
  // Two audiences, one function (the Tool contract has a single `description`):
  //   - the MODEL — the serializer calls this with EMPTY input, so it gets the
  //     full API contract (the only SuperEdit prose that reaches the wire);
  //   - the PERMISSION DIALOG — `toolExecution.ts` calls it with the REAL
  //     input, so a call that supplied `description` labels itself with that
  //     one-line summary instead of the whole contract.
  description: async (input: SuperEditInput) =>
    input.description?.trim() || SUPER_EDIT_TOOL_DESCRIPTION,
  checkInput: checkInput,
  call,
})
