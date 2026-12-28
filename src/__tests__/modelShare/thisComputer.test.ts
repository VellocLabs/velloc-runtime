import { afterEach, expect, it, vi } from 'vitest'

import { forgetHostFactsForTesting, rememberHostFacts } from '../../browser/bridge/hostFacts'
import { systemText, thisComputer } from '../../browser/modelShare/thisComputer'
import { readRedeemRequest, readShareSystem } from '../../browser/modelShare/wire'
import { deviceKeyText } from './sharer/fixtures'

afterEach(() => {
  forgetHostFactsForTesting()
  vi.unstubAllGlobals()
})

it('is what the host says of its system, with the processor type', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' })
  expect(thisComputer()).toBeNull()
  rememberHostFacts({ home: '/home/ada', osVersion: 'Ubuntu 26.04 LTS' })
  const system = thisComputer()
  expect(system).toMatchObject({ os: 'Ubuntu 26.04 LTS', arch: expect.any(String) })
  expect(systemText(system!)).toBe(`Ubuntu 26.04 LTS · ${system!.arch === 'x86_64' ? 'x64' : system!.arch}`)
  expect(systemText({ os: 'Ubuntu' })).toBe('Ubuntu')
})

it.each<[unknown, object | null]>([
  [{ os: 'Windows 11', arch: 'x86_64', more: 1 }, { os: 'Windows 11', arch: 'x86_64' }],
  [{ os: 'Windows 11', arch: 7 }, { os: 'Windows 11' }],
  [{ os: 'x'.repeat(81) }, null],
  [{ os: 'a\nb' }, null],
  ['Windows', null],
  [undefined, null],
])('is read from a person as plain text or not at all: %j', (sent, read) => {
  expect(readShareSystem(sent)).toEqual(read)
})

it('refuses no request for its system', () => {
  const deviceKey = deviceKeyText(4)
  expect(readRedeemRequest(JSON.stringify({ deviceKey, name: 'Ada', system: { os: 'Windows 11' } }))).toEqual({ deviceKey, name: 'Ada', system: { os: 'Windows 11' } })
  expect(readRedeemRequest(JSON.stringify({ deviceKey, system: { os: '\u202E' } }))).toEqual({ deviceKey })
  const device = { code: 'A'.repeat(43), source: 'tpm' }
  expect(readRedeemRequest(JSON.stringify({ deviceKey, device: { ...device, more: 1 } }))).toEqual({ deviceKey, device })
  const where = { country: 'NZ', ip: '2001:db8::7' }
  expect(readRedeemRequest(JSON.stringify({ deviceKey, ...where }))).toEqual({ deviceKey, ...where })
  for (const bad of [{ country: 'XX' }, { country: 'nz' }, { country: 'T1' }, { ip: 'example' }, { ip: 'abcd' }, { ip: `1.${'1'.repeat(45)}` }]) {
    expect(readRedeemRequest(JSON.stringify({ deviceKey, ...bad }))).toEqual({ deviceKey })
  }
  for (const bad of [{ ...device, source: 'serial' }, { ...device, code: 'AAAA' }, 'tpm']) {
    expect(readRedeemRequest(JSON.stringify({ deviceKey, device: bad }))).toEqual({ deviceKey })
  }
})

it.each([
  [{ os: 'Windows NT 10.0.22621', arch: 'x86_64' }, 'Windows 11 10.0.22621 · x64'],
  [{ os: 'Windows NT 10.0.19045', arch: 'arm64' }, 'Windows 10 10.0.19045 · arm64'],
  [{ os: 'Windows 11 Pro 10.0.26200' }, 'Windows 11 Pro 10.0.26200'],
  [{ os: 'Windows NT 6.3' }, 'Windows NT 6.3'],
])('is shown under the name people know: %j', (system, text) => {
  expect(systemText(system)).toBe(text)
})
