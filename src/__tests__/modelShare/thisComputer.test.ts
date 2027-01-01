import { afterEach, expect, it, vi } from 'vitest'

import { forgetHostFactsForTesting, rememberHostFacts } from '../../browser/bridge/hostFacts'
import { getProductName } from '../../branding/productName'
import { osText, shortSystemText, systemText, thisComputer } from '../../browser/modelShare/thisComputer'
import { readRedeemRequest, readShareSystem } from '../../browser/modelShare/wire'

afterEach(() => {
  forgetHostFactsForTesting()
  vi.unstubAllGlobals()
})

it('is what the host says of its system, with the processor type', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' })
  expect(thisComputer(null)).toBeNull()
  rememberHostFacts({ home: '/home/ada', osVersion: 'Ubuntu 26.04 LTS' })
  const system = thisComputer(null)
  expect(system).toMatchObject({ os: 'Ubuntu 26.04 LTS', arch: expect.any(String) })
  expect(systemText(system!)).toBe(`Ubuntu 26.04 LTS · ${system!.arch === 'x86_64' ? 'x64' : system!.arch}`)
  expect(systemText({ os: 'Ubuntu' })).toBe('Ubuntu')
})

it('names the distribution in the place of the Linux kernel', () => {
  expect(thisComputer('Ubuntu 24.04')).toBeNull()
  rememberHostFacts({ osVersion: 'Linux 7.0.0-56-generic', appVersion: '1.155.4.91' })
  expect(thisComputer('Ubuntu 24.04')).toMatchObject({ os: 'Ubuntu 24.04', version: '1.155.4.91' })
  expect(thisComputer(null)).toMatchObject({ os: 'Linux 7.0.0-56-generic' })
})

it('has the version of the app when the host names it, and never one that is no version', () => {
  rememberHostFacts({ osVersion: 'Ubuntu 26.04 LTS', appVersion: '1.155.3.80' })
  const system = thisComputer(null)!
  expect(system.version).toBe('1.155.3.80')
  expect(systemText({ os: 'Ubuntu', version: system.version! })).toBe(`Ubuntu · ${getProductName()} 1.155.3.80`)
  expect(osText(system)).not.toContain('1.155')
  expect(shortSystemText({ os: 'Windows 11 Pro 10.0.26200', arch: 'x86_64', version: system.version! })).toBe('Windows 11 Pro · x64 · 1.155.3.80')
  for (const version of ['1 <b>', '', 'x'.repeat(41), 7]) expect(readShareSystem({ os: 'Ubuntu', version })).toEqual({ os: 'Ubuntu' })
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
  expect(readRedeemRequest(JSON.stringify({ name: 'Ada', system: { os: 'Windows 11' } }))).toEqual({ name: 'Ada', system: { os: 'Windows 11' } })
  expect(readRedeemRequest(JSON.stringify({ system: { os: '\u202E' } }))).toEqual({})
  const device = { code: 'A'.repeat(43), source: 'tpm' }
  expect(readRedeemRequest(JSON.stringify({ device: { ...device, more: 1 } }))).toEqual({ device })
  const where = { country: 'NZ', ip: '2001:db8::7' }
  for (const told of [where, { country: 'XX' }]) expect(readRedeemRequest(JSON.stringify(told))).toEqual(told)
  for (const bad of [{ country: 'nz' }, { country: 'T1' }, { ip: 'example' }, { ip: 'abcd' }, { ip: `1.${'1'.repeat(45)}` }]) {
    expect(readRedeemRequest(JSON.stringify(bad))).toEqual({})
  }
  for (const bad of [{ ...device, source: 'serial' }, { ...device, code: 'AAAA' }, 'tpm']) {
    expect(readRedeemRequest(JSON.stringify({ device: bad }))).toEqual({})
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
