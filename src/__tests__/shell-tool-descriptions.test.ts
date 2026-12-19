// The shell tools' descriptions send the model to the file tools. Whoever is
// shown a shell must also be shown every file tool those descriptions name:
// a bundled session type on either channel, and a built-in sub-agent (F-21).

import { afterEach, describe, expect, it } from 'vitest'
import { BUILT_IN_AGENTS } from '../agents/builtInAgents'
import type { TemplateConfig } from '../prompting/templateParsing'
import {
  __setTemplateChannelForTest,
  __templateBundleForTest,
  getTemplate,
} from '../prompting/templateRegistry'
import { EXEC_HOST_TOOLS } from '../toolkit/builtin/host/exec'
import { TOOL_GROUPS, expandGroups, isToolGroup } from '../toolkit/builtin/toolGroups'

const SHELL_TOOLS: readonly string[] = TOOL_GROUPS.shell
const READ_TOOLS: readonly string[] = TOOL_GROUPS.read
const CHANGE_TOOLS: readonly string[] = [...TOOL_GROUPS.edit, ...TOOL_GROUPS.superedit]
const FILE_TOOLS: readonly string[] = [...READ_TOOLS, ...CHANGE_TOOLS]

type ToolLists = Pick<TemplateConfig, 'tools' | 'deferredTools' | 'sealedTools'>

/** The file tools a description names, as whole words. */
function namedFileTools(description: string): string[] {
  return FILE_TOOLS.filter(name => new RegExp(`\\b${name}\\b`).test(description))
}

/** The tools of the group units in a list; a skill unit owns no named tool. */
function groupTools(units: readonly string[] | undefined): Set<string> {
  return expandGroups((units ?? []).filter(isToolGroup))
}

/**
 * The built-in tools a session of this type starts with in view: what `tools:`
 * lists, or every group's tools without an allowlist. A deferred group hides
 * its tools unless a group entry of `tools:` holds them (a tool listed by its
 * own name does not count); a sealed group hides them always.
 */
function shownTools(config: ToolLists): Set<string> {
  const tools = config.tools ?? []
  const shown = expandGroups(tools.length > 0 ? tools : Object.keys(TOOL_GROUPS))
  const listedByGroup = groupTools(tools)
  for (const tool of groupTools(config.deferredTools)) {
    if (!listedByGroup.has(tool)) shown.delete(tool)
  }
  for (const tool of groupTools(config.sealedTools)) shown.delete(tool)
  return shown
}

describe("shownTools (this file's reading of a manifest)", () => {
  it('follows the allowlist, hides a deferred group unless a listed group holds it, and always hides a sealed one', () => {
    expect([...shownTools({ tools: ['read', 'shell'] })].sort()).toEqual([...READ_TOOLS, ...SHELL_TOOLS].sort())
    expect(shownTools({ tools: ['read', 'shell'], deferredTools: ['shell'] }).has('Bash')).toBe(true)
    expect(shownTools({ tools: ['Read', 'shell'], deferredTools: ['read'] }).has('Read')).toBe(false)
    expect(shownTools({ tools: ['Bash'], deferredTools: ['shell'] }).has('Bash')).toBe(false)
    expect(shownTools({ tools: ['read', 'shell'], sealedTools: ['shell'] }).has('Bash')).toBe(false)
    expect(shownTools({}).has('Bash')).toBe(true)
    expect(shownTools({ deferredTools: ['shell'] }).has('Bash')).toBe(false)
    expect(shownTools({ sealedTools: ['read'] }).has('Read')).toBe(false)
  })
})

describe('shell tool descriptions', () => {
  afterEach(() => __setTemplateChannelForTest(null))

  const shells = EXEC_HOST_TOOLS.filter(tool => SHELL_TOOLS.includes(tool.name))

  it('cover both shells, and name the read tools and no file-changing tool', () => {
    expect(shells.map(tool => tool.name).sort()).toEqual([...SHELL_TOOLS].sort())
    for (const shell of shells) {
      // Session types change files with different tools, so the one text
      // names none of them.
      expect(namedFileTools(shell.description).sort()).toEqual([...READ_TOOLS].sort())
    }
  })

  it('name only file tools that every bundled type with a shell shows beside it', () => {
    let checked = 0
    for (const channel of ['stable', 'beta'] as const) {
      __setTemplateChannelForTest(channel)
      const bundle = __templateBundleForTest()
      // A beta-only type has no stable manifest; `getTemplate` answers for it on beta alone.
      for (const type of new Set([...bundle.templateTypes, ...bundle.betaTemplateTypes])) {
        const config = getTemplate(type)?.config
        if (!config) continue
        const shown = shownTools(config)
        for (const shell of shells) {
          if (!shown.has(shell.name)) continue
          checked += 1
          for (const fileTool of namedFileTools(shell.description)) {
            expect(
              shown.has(fileTool),
              `${type} on ${channel} shows ${shell.name}, whose description names ${fileTool}`,
            ).toBe(true)
          }
          // The descriptions also point at a file-changing tool: the type shows one.
          expect(
            CHANGE_TOOLS.some(name => shown.has(name)),
            `${type} on ${channel} shows ${shell.name} but no tool that changes files`,
          ).toBe(true)
        }
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('name only file tools that a built-in sub-agent with a shell keeps', () => {
    let checked = 0
    for (const agent of BUILT_IN_AGENTS) {
      const keeps = (tool: string) =>
        (!agent.tools || agent.tools.includes(tool)) && !agent.disallowedTools?.includes(tool)
      for (const shell of shells) {
        if (!keeps(shell.name)) continue
        checked += 1
        // A read-only sub-agent has no file-changing tool. The descriptions
        // name none, so the read tools are all it must keep.
        for (const fileTool of namedFileTools(shell.description)) {
          expect(
            keeps(fileTool),
            `${agent.name} keeps ${shell.name}, whose description names ${fileTool}`,
          ).toBe(true)
        }
      }
    }
    expect(checked).toBeGreaterThan(0)
  })
})
