import { buildTeammatePromptAddendum } from '../../team/teammateBrief'
import { SAFE_CODE_TEMPLATE_TYPE } from '../../toolkit/builtin/team/teammateTaskTools'

/** A teammate's system-prompt suffix: the session's suffix with the teammate addendum after it. */
export function appendTeammateAddendum({
  effectiveAppendSystemPrompt,
  resolvedOptions,
  templateType,
  coreState,
}: {
  effectiveAppendSystemPrompt: string | undefined
  resolvedOptions: { teammateName?: string; untrustedReadRoot?: string }
  templateType: string
  coreState: { options: { cwd?: string } }
}): string {
  const teammateAddendum = buildTeammatePromptAddendum({
    teammateName: resolvedOptions.teammateName ?? '',
    untrusted:
      templateType === SAFE_CODE_TEMPLATE_TYPE ||
      Boolean(resolvedOptions.untrustedReadRoot),
    ...(coreState.options.cwd ? { cwd: coreState.options.cwd } : {}),
    // The ENFORCED boundary, so the addendum names the real root rather
    // than the cwd that usually equals it — they diverge when the lead
    // prepared no directory and the boundary fell back to the project.
    ...(resolvedOptions.untrustedReadRoot
      ? { readRoot: resolvedOptions.untrustedReadRoot }
      : {}),
  })
  return effectiveAppendSystemPrompt
    ? `${effectiveAppendSystemPrompt}

${teammateAddendum}`
    : teammateAddendum
}
