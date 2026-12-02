import type { BrowserBridgeTransport } from '../bridge/protocol/core'
import { createBridgeRoute } from '../bridge/protocol/core'
import { hostFacts } from '../bridge/hostFacts'
import { warnWhenLong } from '../../utils/warnWhenLong'

/**
 * What the host says about the user's home: `home` when it names one, `none`
 * when it answers that there is none, `unanswered` when the ask failed or
 * there was no port to ask.
 */
export type HostHomeAnswer = 'none' | 'home' | 'unanswered'

/**
 * What masking's boot does with the host's answer.
 *
 * Security: masking is settled off only on the host's own "no home". Any
 * other answer while masking is still unknown asks again; it never turns
 * masking off.
 */
export function maskingStepAfterHomeAnswer(
  answer: HostHomeAnswer,
  maskingKnown: boolean,
): 'settle-off' | 'ask-again' | 'nothing' {
  if (answer === 'none') return 'settle-off'
  return maskingKnown ? 'nothing' : 'ask-again'
}

/**
 * Asks the host for the user's home and waits for its answer, however late.
 *
 * Contract: never `none` without the host's own answer. A request that fails
 * (its port was retired, the route refused) is `unanswered`; the caller asks
 * again later. No request is made when the home was handed over at creation.
 */
export async function askHostHome(
  transport: BrowserBridgeTransport | null,
  requestId: () => string,
): Promise<HostHomeAnswer> {
  if (hostFacts().home) return 'home'
  if (!transport) return 'unanswered'
  const ask = transport
    .request({ id: requestId(), route: createBridgeRoute('fs', 'userHome'), payload: {} })
    .then(
      response => {
        if (!response.ok) return 'unanswered' as const
        const home = response.result as unknown
        return typeof home === 'string' && home.length > 0 ? ('home' as const) : ('none' as const)
      },
      () => 'unanswered' as const,
    )
  return warnWhenLong('fs.userHome (model masking)', ask)
}
