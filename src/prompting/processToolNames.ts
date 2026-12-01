// LLM-facing names of the Bash / Glob / Grep host tools (defined in
// toolkit/builtin/host/{exec,files}.ts) and of the background-task stop tool
// (toolkit/builtin/subAgentControlTools.ts); prose builders use them and they
// must match the definitions' names.

export const SHELL_TOOL_ID = 'Bash'
export const FIND_FILES_TOOL_ID = 'Glob'
export const SEARCH_TEXT_TOOL_ID = 'Grep'
export const JOB_HALT_TOOL_ID = 'TaskStop'
