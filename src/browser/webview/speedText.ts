/** Contract: one line for how fast a model or a person's replies are: `First token 1.2 s · 80 tokens/s`. */
import type { ModelSpeed } from '../../models/usage/modelSpeed'
import type { TranslateFn } from './i18n/translate'

export function speedText(t: TranslateFn, locale: string, speed: ModelSpeed): string {
  const seconds = (speed.firstTokenMs / 1000).toLocaleString(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
  return speed.tokensPerSecond === undefined
    ? t('composerEffort.firstToken', { seconds })
    : t('composerEffort.speed', { seconds, rate: String(speed.tokensPerSecond) })
}
