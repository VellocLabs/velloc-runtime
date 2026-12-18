import type { NexusProviderModelConfig } from '../../types'
import { createExactModelPattern } from '../../patterns'

// Context windows and, from M3 up, output caps come from the model catalog (F-28).
// The M2.x output caps are unpublished, so those versions keep the conservative
// 16,384. M3 and newer accept images; M2.x is text only.
// What every M2.x version states in place of its family row's figures.
const M2_FIGURES = {
  defaultMaxOutputTokens: 16_384,
  maxOutputTokens: 16_384,
  supportsImageInput: false,
} as const

export const MINIMAX_PROVIDER_MODEL_CONFIG: NexusProviderModelConfig = {
  providerId: 'minimax',
  filterMode: 'curated',
  defaultBaseUrl: 'https://api.minimax.io/v1',
  // Runs on a runtime ModelProvider: the Chat Completions codec every
  // OpenAI-compatible provider reuses (the host built this one as an
  // `OpenAiProvider` on chat/completions), over `model.rawStream*`. The host
  // class stays for discovery and the key check.
  wire: { format: 'openai-chat' },
  // PDF input: No document part on MiniMax's API; images from M3 up.
  documentInput: 'rasterize',
  // Figures a row leaves unset come from the catalog: the international
  // platform's records, then the China platform's.
  catalog: { keys: ['minimax', 'minimax-cn'] },
  // Every tier names a family and follows its latest: fast and balanced share
  // the Flash line (the lowest-priced official text model), best the M line.
  // No tier names a `-highspeed` twin: those cost twice the base model.
  fastModel: 'MiniMax-M*-Flash',
  balancedModel: 'MiniMax-M*-Flash',
  bestModel: 'MiniMax-M*',
  // FAMILY rows (`family`, ../../types.ts): each speaks for every version of
  // its line inside `minVersion`..`maxVersion`, so the version the vendor
  // ships next — the `latest` the picker follows — reads the same figures
  // and flags with no edit here. `model` names the version the figures were
  // verified against; a version that differs states only its difference
  // under `versions` (`undefined` takes a field away; `id` makes the
  // version a known one, offered without the provider listing it). A row without
  // `family` is FIXED: one model, offered as itself, followed by nothing.
  models: [
    {
      family: 'MiniMax-M*',
      // Verified: M4 — 1M context, text / image / video input. Thinking is
      // always on (`reasoning_effort` `low`…`max`, default `max`; a request
      // that disables it is rejected). No tier affordance is surfaced: this
      // provider has no reasoning mapper, so no thinking params go out and
      // the model's own default applies.
      model: createExactModelPattern('MiniMax-M4'),
      name: 'MiniMax M4',
      minVersion: '2',
      defaultMaxOutputTokens: 65_536,
      versions: {
        // M3: previous flagship, still served. Same figures.
        '3': { id: 'MiniMax-M3', name: 'MiniMax M3' },
        // The M2.x line: 204,800 tokens, text + tool calls only — see the
        // M2.x note in the header.
        '2.7': { id: 'MiniMax-M2.7', name: 'MiniMax M2.7', ...M2_FIGURES },
        '2.5': { id: 'MiniMax-M2.5', name: 'MiniMax M2.5', ...M2_FIGURES },
        '2.1': { id: 'MiniMax-M2.1', name: 'MiniMax M2.1', ...M2_FIGURES },
        '2': { id: 'MiniMax-M2', name: 'MiniMax M2', ...M2_FIGURES },
      },
    },
    {
      family: 'MiniMax-M*-Flash',
      // Verified: M3.1 Flash — 1M context, text / image / video input,
      // thinking always on like M4.
      model: createExactModelPattern('MiniMax-M3\\.1-Flash'),
      name: 'MiniMax M3.1 Flash',
      minVersion: '3.1',
      defaultMaxOutputTokens: 65_536,
    },
    {
      family: 'MiniMax-M*-highspeed',
      // The high-speed twins. Verified: M4 Highspeed (same model as M4,
      // served faster). M4 spells the suffix `-Highspeed`, the M2.x twins
      // `-highspeed`; ./versions.ts reads both as this one family.
      model: createExactModelPattern('MiniMax-M4-Highspeed'),
      name: 'MiniMax M4 Highspeed',
      minVersion: '2.1',
      defaultMaxOutputTokens: 65_536,
      versions: {
        '2.7': { id: 'MiniMax-M2.7-highspeed', name: 'MiniMax M2.7 Highspeed', ...M2_FIGURES },
        '2.5': { id: 'MiniMax-M2.5-highspeed', name: 'MiniMax M2.5 Highspeed', ...M2_FIGURES },
        // The catalog does not list the M2.1 twin: it states its own window.
        '2.1': {
          id: 'MiniMax-M2.1-highspeed',
          name: 'MiniMax M2.1 Highspeed',
          contextWindow: 204_800,
          ...M2_FIGURES,
        },
      },
    },
  ],
}
