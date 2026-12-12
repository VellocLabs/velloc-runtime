/**
 * The rail's Context card figures (F-9): categories against the chosen window,
 * MCP server instructions shown apart from the system prompt, deferred tools,
 * and the card model's threshold choices and rows.
 */
import { describe, expect, it } from 'vitest'
import { breakdownWindow, type WindowBreakdownInput } from '../mods/windowBreakdown'
import { contextPanelFigures, contextPanelWindow } from '../engine/contextPanel'
import { contextWindowOf } from '../engine/contextWindow'
import { foldTriggerTokens } from '../context/compaction/triggerThreshold'
import {
  contextFill,
  contextRowViews,
  contextThresholdOptions,
  formatPercent,
  formatTokens,
} from '../browser/webview/layout/contextCardModel'
import { relativeAge } from '../browser/webview/layout/memoryDialogModel'

const input: WindowBreakdownInput = {
  model: 'model-a',
  window: 400_000,
  systemChars: 40_000,
  tools: [
    { name: 'Read', chars: 8_000 },
    { name: 'mcp__docs__search', chars: 4_000, server: 'docs' },
  ],
  memoryFiles: [{ path: '/work/AGENTS.md', type: 'Project', chars: 2_000 }],
  memorySectionChars: 0,
  skillListings: [{ text: '- review: Reviews a diff', names: ['review'] }],
  messageChars: 80_000,
  compaction: { enabled: true, threshold: 367_000 },
}

describe('contextPanelFigures', () => {
  const figures = contextPanelFigures(breakdownWindow(input), {
    modelWindowTokens: 1_000_000,
    mcpInstructionChars: 4_000,
    deferred: [
      { name: 'mcp__docs__fetch', serverName: 'docs', tokens: 300 },
      { name: 'NotebookEdit', tokens: 200 },
    ],
  })

  it('lists the used categories largest first, MCP server instructions taken out of the system prompt', () => {
    expect(figures.rows).toEqual([
      { category: 'messages', tokens: 20_000 },
      { category: 'systemPrompt', tokens: 9_000 },
      { category: 'systemTools', tokens: 2_000 },
      { category: 'mcpTools', tokens: 1_000 },
      { category: 'mcpInstructions', tokens: 1_000 },
      { category: 'memoryFiles', tokens: 500 },
      { category: 'skills', tokens: 6 },
    ])
    expect(figures.usedTokens).toBe(33_506)
  })

  it('measures against the window it was given, with the buffer and the free space adding up to it', () => {
    expect(figures.windowTokens).toBe(400_000)
    expect(figures.modelWindowTokens).toBe(1_000_000)
    expect(figures.bufferTokens).toBe(33_000)
    expect(figures.usedTokens + figures.bufferTokens + figures.freeTokens).toBe(400_000)
  })

  it('splits the deferred tools into MCP and system, and keeps the lists', () => {
    expect(figures.deferredMcpTokens).toBe(300)
    expect(figures.deferredSystemTokens).toBe(200)
    expect(figures.deferredMcpTools.map(tool => tool.name)).toEqual(['mcp__docs__fetch'])
    expect(figures.mcpTools).toEqual([{ name: 'mcp__docs__search', serverName: 'docs', tokens: 1_000 }])
    expect(figures.memoryFiles).toEqual([{ path: '/work/AGENTS.md', tokens: 500 }])
    expect(figures.skills.map(skill => skill.name)).toEqual(['review'])
  })

  it('never shows more MCP instructions than the system prompt held', () => {
    const small = contextPanelFigures(breakdownWindow({ ...input, systemChars: 400 }), {
      modelWindowTokens: 400_000,
      mcpInstructionChars: 40_000,
      deferred: [],
    })
    expect(small.rows.find(row => row.category === 'systemPrompt')).toBeUndefined()
    expect(small.rows.find(row => row.category === 'mcpInstructions')?.tokens).toBe(100)
  })

  it('measures against the auto-compact threshold, auto included; the model window only while off', () => {
    const model = contextWindowOf('mock', 'demo')
    const auto = contextPanelWindow('mock', 'demo', { enabled: true })
    expect(auto).toBe(foldTriggerTokens('mock', 'demo'))
    expect(auto).toBeLessThan(model)
    expect(contextPanelWindow('mock', 'demo', { enabled: true, windowTokens: 100_000 })).toBe(
      foldTriggerTokens('mock', 'demo', 100_000),
    )
    expect(contextPanelWindow('mock', 'demo', { enabled: false })).toBe(model)
  })

  it('with auto-compaction off has no buffer', () => {
    const off = contextPanelFigures(breakdownWindow({ ...input, compaction: { enabled: false } }), {
      modelWindowTokens: 400_000,
      mcpInstructionChars: 0,
      deferred: [],
    })
    expect(off.bufferTokens).toBe(0)
    expect(off.freeTokens).toBe(400_000 - off.usedTokens)
  })
})

describe('the Context card model', () => {
  it('offers the fixed thresholds the model window can hold', () => {
    expect(contextThresholdOptions(400_000)).toEqual([400_000, 300_000, 200_000, 100_000])
    expect(contextThresholdOptions(2_000_000)).toEqual([1_000_000, 500_000, 400_000, 300_000, 200_000, 100_000])
    expect(contextThresholdOptions(64_000)).toEqual([])
  })

  it('names Auto by the point auto compacts at, not the model window', () => {
    const extra = { modelWindowTokens: 400_000, mcpInstructionChars: 0, deferred: [] }
    const breakdown = breakdownWindow(input)
    expect(contextPanelFigures(breakdown, { ...extra, autoThresholdTokens: 367_000 }).autoThresholdTokens).toBe(367_000)
    expect(contextPanelFigures(breakdown, extra).autoThresholdTokens).toBe(400_000)
  })

  it('gives Messages its own colour whatever its size, ranks three others and greys the rest', () => {
    const figures = contextPanelFigures(breakdownWindow({ ...input, messageChars: 4_000 }), { modelWindowTokens: 400_000, mcpInstructionChars: 4_000, deferred: [] })
    const views = contextRowViews(figures)
    const swatches = views.used.map(row => [row.key, row.swatch])
    expect(swatches.find(([key]) => key === 'messages')![1]).toBe('c1')
    expect(swatches.filter(([key]) => key !== 'messages').map(([, swatch]) => swatch)).toEqual(['c2', 'c3', 'c4', 'other', 'other', 'other'])
    expect(views.used.findIndex(row => row.key === 'messages')).toBeGreaterThan(0)
    expect(views.reserve.map(row => row.key)).toEqual(['buffer', 'free'])
    expect(views.used.find(row => row.key === 'messages')!.percent).toBeCloseTo(0.25)
  })

  it('raises the summary bar level at 60% and 80% of the percent shown', () => {
    expect([0, 74.4, 74.5, 89.4, 89.5, 120].map(contextFill)).toEqual(['normal', 'normal', 'high', 'high', 'critical', 'critical'])
  })

  it('formats percentages to one decimal and token counts compactly per locale', () => {
    expect(formatPercent(5.44)).toBe('5.4%')
    expect(formatPercent(0.04)).toBe('<0.1%')
    expect(formatTokens(22_000, 'en')).toBe('22K')
    expect(formatTokens(22_000, 'zh')).toBe('2.2万')
  })

  it('says how long ago a memory was saved', () => {
    const now = Date.UTC(2026, 0, 10)
    expect(relativeAge(now - 4 * 24 * 3600_000, now, 'en')).toBe('4 days ago')
    expect(relativeAge(now - 30_000, now, 'en')).toBe('this minute')
  })
})
