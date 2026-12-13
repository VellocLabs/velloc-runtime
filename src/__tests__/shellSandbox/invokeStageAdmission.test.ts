import { describe, expect, it, vi } from 'vitest'

import type { AdmittedRun } from '../../toolkit/run/executeToolCall'
import { invokeStage } from '../../toolkit/run/toolResultShaping'

async function invocationFor(verdict: unknown): Promise<unknown> {
  const call = vi.fn(async () => ({ data: 'ok' }))
  const run = {
    tool: { name: 'PowerShell', call },
    block: { toolCallId: 'call-1' },
    callContext: { options: {} },
    deps: { uuid: () => 'u' },
    rawInput: { command: 'mkdir out' },
    gateVerdict: undefined,
    verdict,
  } as unknown as AdmittedRun
  const stage = invokeStage(run)
  while (!(await stage.next()).done) {
    // Progress updates are not part of this check.
  }
  expect(call).toHaveBeenCalledTimes(1)
  return call.mock.calls[0]![5 as never]
}

describe('the invoke stage hands the admission to the tool', () => {
  it('passes how an allowed call was admitted', async () => {
    expect(await invocationFor({ decision: 'allow', admission: 'acceptEditsWrite' })).toEqual({
      toolCallId: 'call-1',
      shellAdmission: 'acceptEditsWrite',
    })
    expect(await invocationFor({ decision: 'allow', admission: 'personApproved' })).toEqual({
      toolCallId: 'call-1',
      shellAdmission: 'personApproved',
    })
  })

  it('passes none when the verdict recorded none', async () => {
    expect(await invocationFor({ decision: 'allow' })).toEqual({ toolCallId: 'call-1' })
    expect(await invocationFor(undefined)).toEqual({ toolCallId: 'call-1' })
  })
})
