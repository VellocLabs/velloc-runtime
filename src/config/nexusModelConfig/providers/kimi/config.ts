import type { NexusProviderModelConfig } from '../../types'
import { createExactModelPattern } from '../../patterns'

// Context windows come from the model catalog (F-28). The K Pro and K Flash rows
// state their own `maxOutputTokens` (131,072): the documented 1,048,576 maximum is not
// adopted (it equals the whole window).
export const KIMI_PROVIDER_MODEL_CONFIG: NexusProviderModelConfig = {
  providerId: 'kimi',
  filterMode: 'curated',
  // The Kimi Code endpoint — it serves every curated row above; the Moonshot
  // open platform (api.moonshot.cn) serves none of them.
  defaultBaseUrl: 'https://api.kimi.com/coding/v1',
  // Runs on a runtime ModelProvider: the Chat Completions codec — the same one
  // every OpenAI-compatible provider reuses — over `model.rawStream*`. The
  // host class stays for discovery, the key check and the blocking fallback;
  // `usage.ts` reads its document with this codec's auth.
  wire: { format: 'openai-chat' },
  // PDF input: Kimi's chat API takes `image_url`; files go through a separate upload API.
  documentInput: 'rasterize',
  // Figures a row leaves unset come from the catalog's Kimi Code records
  // (global, then China), then the open platform's.
  catalog: { keys: ['kimi-code-plan-global', 'kimi-code-plan-cn', 'moonshotai'] },
  // Fast and balanced share the K Flash FAMILY, best names the K Pro one; each
  // follows its family's latest. No tier names a `-highspeed` twin: those trade quota for
  // speed. ./retired.ts moves a stored pick of a model that left the plan.
  fastModel: 'k*-flash',
  balancedModel: 'k*-flash',
  bestModel: 'k*-pro',
  // FAMILY rows (`family`, ../../types.ts): each speaks for every version of
  // its line inside `minVersion`..`maxVersion`, so the version the vendor
  // ships next — the `latest` the picker follows — reads the same figures
  // and flags with no edit here. `model` names the version the figures were
  // verified against; a version that differs states only its difference
  // under `versions` (`undefined` takes a field away). A row without
  // `family` is FIXED: one model, offered as itself, followed by nothing.
  models: [
    {
      family: 'k*-pro',
      model: createExactModelPattern('k3\\.1-pro'),
      name: 'K3.1 Pro',
      minVersion: '3.1',
      // Thinking is always on: the endpoint rejects a request that disables
      // it (HTTP 400), so there is no `none` pill. Documented default `high`.
      defaultThinkingTier: 'high',
      availableThinkingTiers: ['low', 'high', 'max'],
      defaultMaxOutputTokens: 65_536,
      maxOutputTokens: 131_072,
    },
    {
      family: 'k*-pro-highspeed',
      // Same model as `k3.1-pro`, served faster (2-3x speed, 2x consumption);
      // same tier vocabulary and defaults.
      model: createExactModelPattern('k3\\.1-pro-highspeed'),
      name: 'K3.1 Pro Highspeed',
      minVersion: '3.1',
      defaultThinkingTier: 'high',
      availableThinkingTiers: ['low', 'high', 'max'],
      defaultMaxOutputTokens: 65_536,
      maxOutputTokens: 131_072,
    },
    {
      family: 'k*-flash',
      model: createExactModelPattern('k3\\.2-flash'),
      name: 'K3.2 Flash',
      minVersion: '3.2',
      // Thinking is always on, as on the Pro rows: no `none` pill.
      defaultThinkingTier: 'high',
      availableThinkingTiers: ['low', 'high', 'max'],
      defaultMaxOutputTokens: 65_536,
      maxOutputTokens: 131_072,
    },
  ],
}
