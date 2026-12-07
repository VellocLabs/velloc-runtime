import { describe, expect, it, vi } from 'vitest'

import { TOOL_CALL_STAGES, type AdmittedRun } from '../toolkit/run/executeToolCall'
import {
  ensureScratchpadForCall,
  inputNamesScratchpad,
  scratchpadStage,
} from '../toolkit/run/scratchpadDirectory'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import type { ToolContract } from '../toolkit/toolContract'

const SCRATCHPAD = 'C:/Users/me/AppData/Local/Temp/velloc/s/004211337001/scratchpad'

function tool(readsOnly: (input: Record<string, unknown>) => boolean): ToolContract {
  return { name: 'Probe', readsOnly } as unknown as ToolContract
}

function contextWith(mkdir: (path: string) => Promise<void>, scratchpadDir: string | null = SCRATCHPAD) {
  return {
    options: {
      ...(scratchpadDir ? { sessionScratchpadDir: scratchpadDir } : {}),
      fsOperations: { mkdir },
    },
  } as unknown as ToolCallContext
}

const writes = tool(() => false)
const reads = tool(() => true)

describe('inputNamesScratchpad', () => {
  it('matches the directory in any string of the input, either separator, any case', () => {
    const windows = SCRATCHPAD.replace(/\//g, '\\')
    expect(inputNamesScratchpad({ command: `Set-Content -Path '${windows}\\notes.txt' -Value x` }, SCRATCHPAD)).toBe(true)
    expect(inputNamesScratchpad({ file_path: `${SCRATCHPAD.toUpperCase()}/a.md` }, SCRATCHPAD)).toBe(true)
    expect(inputNamesScratchpad({ steps: [{ args: { to: `${SCRATCHPAD}/out` } }] }, `${SCRATCHPAD}/`)).toBe(true)
    expect(inputNamesScratchpad({ file_path: 'C:/project/a.md', count: 3 }, SCRATCHPAD)).toBe(false)
    expect(inputNamesScratchpad({ file_path: 'C:/project/notes.md', content: `written next to ${SCRATCHPAD}` }, SCRATCHPAD)).toBe(true)
    expect(inputNamesScratchpad({ command: `Set-Location "${SCRATCHPAD}"; Set-Content a b` }, SCRATCHPAD)).toBe(true)
    expect(inputNamesScratchpad({ command: `Set-Content -Path '${SCRATCHPAD}\\a.txt'` }, SCRATCHPAD)).toBe(true)
    expect(inputNamesScratchpad({ file_path: `${SCRATCHPAD}-old/a.md` }, SCRATCHPAD)).toBe(false)
    expect(inputNamesScratchpad({ file_path: `${SCRATCHPAD} (1)/a.md` }, SCRATCHPAD)).toBe(false)
    expect(inputNamesScratchpad({ file_path: `${SCRATCHPAD}\u00e9/a.md` }, SCRATCHPAD)).toBe(false)
    expect(inputNamesScratchpad({ file_path: 'C:/Users/me/AppData/Local/Temp/velloc/s/004211337002/scratchpad/a' }, SCRATCHPAD)).toBe(false)
    expect(inputNamesScratchpad({ file_path: SCRATCHPAD }, '')).toBe(false)
  })
})

describe('ensureScratchpadForCall — the scratchpad appears on the first call that may write into it', () => {
  it('creates the directory before a writing call that names it', async () => {
    const mkdir = vi.fn(async () => {})
    await ensureScratchpadForCall(writes, { command: `echo hi > "${SCRATCHPAD}/hi.txt"` }, contextWith(mkdir))
    expect(mkdir).toHaveBeenCalledExactlyOnceWith(SCRATCHPAD)
  })

  it('leaves it alone for a read-only call, a call elsewhere, or a session with no scratchpad', async () => {
    const mkdir = vi.fn(async () => {})
    await ensureScratchpadForCall(reads, { file_path: `${SCRATCHPAD}/hi.txt` }, contextWith(mkdir))
    await ensureScratchpadForCall(writes, { file_path: 'C:/project/hi.txt' }, contextWith(mkdir))
    await ensureScratchpadForCall(writes, { file_path: `${SCRATCHPAD}/hi.txt` }, contextWith(mkdir, null))
    expect(mkdir).not.toHaveBeenCalled()
  })

  it('a tool whose read-only check throws is treated as one that may write', async () => {
    const mkdir = vi.fn(async () => {})
    const broken = tool(() => {
      throw new Error('bad input')
    })
    await ensureScratchpadForCall(broken, { file_path: `${SCRATCHPAD}/a` }, contextWith(mkdir))
    expect(mkdir).toHaveBeenCalledOnce()
  })

  it('a failed create does not fail the call', async () => {
    const mkdir = vi.fn(async () => {
      throw new Error('denied')
    })
    await expect(ensureScratchpadForCall(writes, { file_path: `${SCRATCHPAD}/a` }, contextWith(mkdir))).resolves.toBeUndefined()
  })
})

describe('the scratchpad stage', () => {
  it('runs after the halt for the user and right before the tool', () => {
    const names = TOOL_CALL_STAGES.map(stage => stage.name)
    expect(names.indexOf('scratchpad')).toBe(names.indexOf('haltForUser') + 1)
    expect(names.indexOf('invoke')).toBe(names.indexOf('scratchpad') + 1)
  })

  it('reads the input the call runs under, after a gate rewrote it', async () => {
    const mkdir = vi.fn(async () => {})
    const run = {
      tool: writes,
      rawInput: { file_path: 'C:/project/a.md' },
      gateVerdict: { behavior: 'allow', updatedInput: { file_path: `${SCRATCHPAD}/a.md` } },
      callContext: contextWith(mkdir),
    } as unknown as AdmittedRun
    const stage = scratchpadStage(run)
    const step = await stage.next()
    expect(step).toEqual({ done: true, value: 'continue' })
    expect(mkdir).toHaveBeenCalledExactlyOnceWith(SCRATCHPAD)
  })
})
