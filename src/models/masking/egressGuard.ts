/**
 * Security: The egress guard of model egress masking (F-39). Scans what is
 * about to be sent to a model provider (URL, header values, query values,
 * body) for any rule's `match`, after the driver, a provider mod's request
 * hooks and the id mapper have run. The body is read as UTF-8 whatever its
 * type, so a JSON or protobuf body is scanned alike; in addition each match is
 * looked for in its JSON-escaped forms. Host-side placeholders
 * (`{{secret:NAME}}`, `{{oauth:NAME}}`) are not scanned: the host expands
 * them, and their names are not content.
 */
import type { CompiledMasking } from './maskingRules'
import { maskingRefusalMessage } from '../../utils/maskingRefusal'

export type EgressRequest = {
  url: string
  headers?: Record<string, string>
  queryParams?: Record<string, string>
  body?: Uint8Array
}

export type EgressResidual = { where: string; rule: number }

/** Thrown before a request that still holds a `match` is sent. The message is
 *  a machine-readable marker, not prose: the error card reads it with
 *  `maskingRefusalOf` and shows catalog text. */
export class MaskingResidualError extends Error {
  constructor(readonly residual: EgressResidual) {
    super(maskingRefusalMessage({ kind: 'residual', rule: residual.rule + 1, where: residual.where }))
    this.name = 'MaskingResidualError'
  }
}

/** Thrown before a request holding a `text/*` document that cannot be read
 *  as UTF-8 text: it cannot be masked, so it is not sent. */
export class MaskingUndecodableError extends Error {
  constructor(readonly where: string) {
    super(maskingRefusalMessage({ kind: 'undecodable' }))
    this.name = 'MaskingUndecodableError'
  }
}

/** Thrown instead of sending while masking is wanted but cannot be applied:
 *  its settings are not read yet (`unknown`) or its table is unusable
 *  (`broken`). Nothing is sent. */
export class MaskingUnavailableError extends Error {
  constructor(readonly reason: 'unknown' | 'broken') {
    super(maskingRefusalMessage({ kind: reason }))
    this.name = 'MaskingUnavailableError'
  }
}

/** Whether masking stopped the request: a refusal, which no retry changes. */
export function isMaskingRefusal(error: unknown): boolean {
  return error instanceof MaskingResidualError
    || error instanceof MaskingUnavailableError
    || error instanceof MaskingUndecodableError
}

/** Host-side placeholders; the host expands them, so their names stay as written. */
export const HOST_PLACEHOLDER = /\{\{(?:secret|oauth):[^}]*\}\}/g
const DECODER = new TextDecoder('utf-8')

function escapedForms(match: string): string[] {
  const forms = new Set<string>()
  const json = JSON.stringify(match).slice(1, -1)
  if (json !== match) forms.add(json)
  const toAscii = (upper: boolean) =>
    json.replace(/[^\x00-\x7f]/g, ch => {
      const hex = ch.charCodeAt(0).toString(16).padStart(4, '0')
      return `\\u${upper ? hex.toUpperCase() : hex}`
    })
  for (const form of [toAscii(false), toAscii(true)]) if (form !== match) forms.add(form)
  return [...forms]
}

/** Shortest run taken as an opaque blob: shorter strings are never exempt. */
const MIN_OPAQUE_LENGTH = 32
const BASE64_RUN = /^(?:[A-Za-z0-9+/]+|[A-Za-z0-9_-]+)=*$/
const DATA_URL_BASE64 = /^data:[^,]*;base64,/

/** The base64 run inside `value` (a bare run or a `data:…;base64,` URL) when
 *  it is long enough to be exempt from the body scan; else undefined. */
export function opaqueBlobOf(value: string): string | undefined {
  const run = value.replace(DATA_URL_BASE64, '')
  return run.length >= MIN_OPAQUE_LENGTH && BASE64_RUN.test(run) ? run : undefined
}

function bodyResidual(masking: CompiledMasking, body: string): number | undefined {
  const plain = masking.residualIn(body)
  if (plain !== undefined) return plain
  for (let rule = 0; rule < masking.rules.length; rule += 1) {
    for (const form of escapedForms(masking.rules[rule]!.match)) {
      if (body.includes(form)) return rule
    }
  }
  return undefined
}

/** `body` with every occurrence of each blob (and its `\/`-escaped form)
 *  replaced by NUL, which no rule may contain, so no match spans a cut. */
function withoutBlobs(body: string, blobs: ReadonlySet<string>): string {
  let out = body
  for (const blob of blobs) {
    out = out.split(blob).join('\u0000')
    if (blob.includes('/')) out = out.split(blob.replaceAll('/', '\\/')).join('\u0000')
  }
  return out
}

/**
 * Scans one request; the first residual found, or undefined. `opaqueBlobs`
 * are base64 runs the masker left whole by design (image and non-text
 * document data, signatures, encrypted reasoning): a match inside one is a
 * chance collision in binary data, not text, and is not reported. Text
 * outside them is still scanned in full; URL, headers and query values are
 * never exempt.
 */
export function findEgressResidual(
  masking: CompiledMasking,
  request: EgressRequest,
  opaqueBlobs: ReadonlySet<string> = new Set(),
): EgressResidual | undefined {
  const inText = (text: string, where: string): EgressResidual | undefined => {
    const rule = masking.residualIn(text)
    return rule === undefined ? undefined : { where, rule }
  }
  const found = inText(request.url, 'url')
  if (found) return found
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    const hit = inText(`${name}: ${value.replace(HOST_PLACEHOLDER, '')}`, `header:${name.toLowerCase()}`)
    if (hit) return hit
  }
  for (const [name, value] of Object.entries(request.queryParams ?? {})) {
    const hit = inText(`${name}=${value.replace(HOST_PLACEHOLDER, '')}`, `query:${name}`)
    if (hit) return hit
  }
  if (request.body && request.body.byteLength > 0) {
    const body = DECODER.decode(request.body)
    let rule = bodyResidual(masking, body)
    // Only a body that hits is cut, so the common request pays nothing extra.
    if (rule !== undefined && opaqueBlobs.size > 0) rule = bodyResidual(masking, withoutBlobs(body, opaqueBlobs))
    if (rule !== undefined) return { where: 'body', rule }
  }
  return undefined
}
