/**
 * Renders the system prompt and the ambient context for one model: the
 * provider's sections, then the memory (or instruction-persistence) section
 * and the scratchpad section, the instruction files as user context, and
 * finally the extensions' `prompt.section` → `prompt.compose` →
 * `prompt.context` chain over the result.
 */
import type { WorkingState, Message } from '../runtime/RuntimeTypes'
import type {
  SystemPromptNamedPart,
  SystemPromptParts,
} from '../runtime/interfaces/PromptContextProvider'
import { buildMemorySystemPrompt } from '../memory/memoryPrompt'
import { sessionToolConfig, templateWriteToolName } from '../prompting/templateRegistry'
import {
  formatMemoryFilesForPrompt,
  gatherInstructionDocs,
  instructionPersistenceFallbackPrompt,
} from '../memory/instructionFiles'
import { promptFolders } from '../messages/folderNotices'
import { readSessionEnvironment, startingFoldersOf } from '../sessions/sessionEnvironment'
import { gatherSystemPromptSources } from './systemPromptSources'
import { resolvePromptProfile } from '../prompting/promptProfile'
import { composeSectionsOf, instructionKindOf, memoryTypeOf } from '../mods/promptEvents'
import { augmentedAppStateForDeferral, shouldHideToolFromModel } from '../toolkit/run/deferredTools'
import { PLAN_OFF_TOOL_ID } from '../toolkit/builtin/planExit'
import type { SessionLedger } from './sessionLedger'

/** How a render differs from the turn's own. */
export type PromptRenderChoice = {
  /** False: skip the extensions' prompt hooks (the caller raises its own). */
  withMods?: boolean
  /** Restrict the tool catalog to these names. */
  onlyTools?: readonly string[]
}

type InstructionFile = Awaited<ReturnType<typeof gatherInstructionDocs>>[number]

/** The tools the model sees on this render: plan exit only in plan mode,
 *  none still deferred. The request's tool list applies the same filter. */
export function visibleToolNames(
  ledger: SessionLedger,
  rows: readonly Message[],
  appState: WorkingState = ledger.config.readAppState(),
): string[] {
  const { config } = ledger
  return config.tools
    .filter(tool => {
      if (tool.name === PLAN_OFF_TOOL_ID && appState.permissionRules.mode !== 'plan') return false
      return !shouldHideToolFromModel(
        tool,
        augmentedAppStateForDeferral({
          readAppState: () => appState,
          messages: rows,
          options: { tools: config.tools, runtimeConfig: config.runtimeConfig },
        }),
        config.runtimeConfig,
      )
    })
    .map(tool => tool.name)
}

/** The section that points the model at its per-session scratch directory;
 *  null when the directory cannot be resolved. */
export function scratchpadSection(ledger: SessionLedger): string | null {
  const dir = ledger.config.sessionScratchpadDir
  if (!dir) return null
  return [
    '',
    '# Scratchpad',
    '',
    'This session has a scratchpad directory for temporary files — intermediate results, scripts, and outputs that do not belong in the project:',
    '',
    `\`${dir}\``,
    '',
    'Always put those files there instead of a system temp directory (such as /tmp): the directory is separate from the project, so files in it are generally read and written without a permission prompt. A session and the agents it starts normally use the same directory: hand a file over by its path, and give your files names that another agent working at the same time would not pick. A reboot or routine cleanup can remove its contents, so anything the user will want to keep belongs somewhere durable. Use /tmp only when the user explicitly asks for it.',
    '',
    'Whenever you name a scratchpad file to the user, give the complete absolute path in one piece: not a bare filename, not a path that starts at the scratchpad directory, and not the directory followed by the filename. A shortened path is resolved against the working directory and leads nowhere.',
  ].join('\n')
}

/** The memory section and the instruction files, loaded side by side. */
function loadMemory(ledger: SessionLedger): Promise<[string | null, InstructionFile[]]> {
  const { config } = ledger
  return Promise.all([
    buildMemorySystemPrompt({
      cwd: config.cwd,
      fs: config.fsOperations,
      projectRoot: config.projectRoot,
      homeDir: config.homeDir,
      memorySettings: config.memorySettings,
      runtimeConfig: config.runtimeConfig,
      // The section explains how to save a memory, so it names the write
      // tool this session type registers.
      writeToolName: templateWriteToolName(sessionToolConfig(config)),
    }),
    instructionFilesOf(ledger),
  ]) as Promise<[string | null, InstructionFile[]]>
}

/** The instruction files a render of this session loads. */
export async function instructionFilesOf(ledger: SessionLedger): Promise<InstructionFile[]> {
  const { config } = ledger
  const environment = await readSessionEnvironment(ledger.sessionId()).catch(() => undefined)
  return gatherInstructionDocs({
    cwd: config.cwd,
    fs: config.fsOperations,
    projectRoot: config.projectRoot,
    extraRoots: environment ? startingFoldersOf(environment) : [],
    homeDir: config.homeDir,
    memorySettings: config.memorySettings,
    // An untrusted child reads its instructions from inside its boundary.
    readRoot: config.untrustedReadRoot,
    runtimeConfig: config.runtimeConfig,
  }) as Promise<InstructionFile[]>
}

type Rendered = { sections: SystemPromptNamedPart[]; userContext: Record<string, string> }

/** Runs the extensions' prompt hooks over a render. */
async function runPromptHooks(
  ledger: SessionLedger,
  rendered: Rendered,
  facts: { model: string; providerId: string | undefined; tools: string[]; files: InstructionFile[] },
): Promise<Rendered> {
  const mods = ledger.config.mods!
  const profile = resolvePromptProfile({ providerId: facts.providerId, modelId: facts.model })
  // A Stop does not wait out a hook's time budget.
  const signal = ledger.cancelSource.signal
  let composed = composeSectionsOf(rendered.sections)
  composed = await mods.promptSections!(composed, signal)
  composed = await mods.promptCompose!(
    {
      model: facts.model,
      promptModel: facts.model,
      surfaces: ['desktop'],
      tools: facts.tools,
      outputStyle: null,
      traits: profile === 'lean' ? ['lean'] : [],
    },
    composed,
    signal,
  )
  const sections = composed.map(section => ({ name: section.id, text: section.text }))
  const before = rendered.userContext
  const blocks = Object.entries(before).map(([name, text]) => ({ name, text }))
  const instructionFiles = facts.files.map(file => ({
    path: file.path,
    kind: instructionKindOf(file.type),
    content: file.content,
    ...(file.parent !== undefined ? { parent: file.parent } : {}),
  }))
  const context = await mods.promptContext!({ blocks, instructionFiles }, signal)
  const next: Record<string, string> = Object.fromEntries(context.blocks.map(block => [block.name, block.text]))
  // The file list and the instruction text stay in step: a changed list is
  // rendered again unless a hook already rewrote the text itself.
  if (context.instructionFiles && next.instructionText !== undefined && next.instructionText === before.instructionText) {
    const text = formatMemoryFilesForPrompt(
      context.instructionFiles.map(file => ({
        path: file.path,
        type: memoryTypeOf(file.kind),
        content: file.content,
        ...(file.parent !== undefined ? { parent: file.parent } : {}),
      })),
    )
    if (text) next.instructionText = text
    else delete next.instructionText
  }
  return { sections, userContext: next }
}

/** Renders the prompt for `model` over `rows`, under `providerId`. */
export async function assemblePrompt(
  ledger: SessionLedger,
  model: string,
  rows: readonly Message[] = ledger.rows,
  providerId: string | undefined = ledger.config.userSpecifiedProviderId,
  render: PromptRenderChoice = {},
): Promise<SystemPromptParts> {
  const { config } = ledger
  const appState = config.readAppState()
  const roots = appState.permissionRules.extraWorkspaceRoots
  const tools = visibleToolNames(ledger, rows, appState).filter(
    name => !render.onlyTools || render.onlyTools.includes(name),
  )
  const parts = await gatherSystemPromptSources(
    {
      tools: config.tools,
      mcpServers: config.mcpServerInstructions?.() ?? [],
      mcpServerFailures: config.mcpServerFailures?.() ?? [],
      visibleToolNames: tools,
      mainLoopModel: model,
      extraWorkspaceRoots: promptFolders(appState.attachmentState, roots instanceof Map ? Array.from(roots.keys()) : [], rows),
      gitRepository: appState.attachmentState?.gitRepository,
      versionControl: appState.attachmentState?.versionControl,
      mcpClients: config.mcpClients,
      customSystemPrompt: config.promptOverride,
      appendSystemPrompt: config.promptSuffix,
      mutableMessages: rows,
      cwd: config.cwd,
      providerId,
      flashMode: config.flashMode,
      templateType: config.templateType,
    },
    { promptContextProvider: config.promptContextProvider },
  )
  const [memoryText, files] = await loadMemory(ledger)
  ledger.promptInstructionPaths.clear()
  for (const file of files) ledger.promptInstructionPaths.add(file.path)
  const instructions = formatMemoryFilesForPrompt(files)
  const userContext = instructions ? { ...parts.userContext, instructionText: instructions } : parts.userContext
  // Without the memory section the rules for instruction files still ship.
  const base: SystemPromptNamedPart[] = parts.sections ?? parts.defaultSystemPrompt.map(text => ({ text }))
  const withMemory: SystemPromptNamedPart[] = memoryText
    ? [...base, { name: 'memory', text: memoryText }]
    : [...base, { name: 'instruction_persistence', text: instructionPersistenceFallbackPrompt() }]
  const scratch = scratchpadSection(ledger)
  let rendered: Rendered = {
    sections: scratch ? [...withMemory, { name: 'scratchpad', text: scratch }] : withMemory,
    userContext,
  }
  const mods = config.mods
  if (render.withMods !== false && mods?.hasPromptHooks?.() && mods.promptSections && mods.promptCompose && mods.promptContext) {
    rendered = await runPromptHooks(ledger, rendered, { model, providerId, tools, files })
  }
  return {
    ...parts,
    defaultSystemPrompt: rendered.sections.map(section => section.text),
    sections: rendered.sections,
    userContext: rendered.userContext,
  }
}
