/**
 * Contract: the channel's records (F-47). One sealer and one opener per
 * direction, each counting its own records from 0. A record is the type byte
 * followed by AES-256-GCM ciphertext and tag; its plaintext is a flags byte
 * followed by the data.
 *
 * Security: the sequence number is the nonce and is never on the wire, so a
 * dropped, repeated or reordered record fails to open. The counter advances
 * only when a record was sealed or opened, and a key is used in one direction.
 */
import { concatBytes, source } from '../bytes'
import { CHANNEL_LABEL } from './handshake'

export const TYPE_RECORD = 0x10
export const FLAG_COMPRESSED = 0x01
export const FLAG_BINARY = 0x02
export const FLAG_FINAL = 0x04
export const KNOWN_FLAGS = FLAG_COMPRESSED | FLAG_BINARY | FLAG_FINAL

/** Largest plaintext of one record, flags byte included. */
export const MAX_RECORD_PLAINTEXT = 16 * 1024 * 1024
const TAG_BYTES = 16

function nonceFor(sequence: number): Uint8Array {
  const nonce = new Uint8Array(12)
  const view = new DataView(nonce.buffer)
  view.setUint32(4, Math.floor(sequence / 0x1_0000_0000))
  view.setUint32(8, sequence >>> 0)
  return nonce
}

async function importKey(raw: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', source(raw), 'AES-GCM', false, [usage])
}

export type RecordSealer = { seal(flags: number, data: Uint8Array): Promise<Uint8Array> }
export type OpenedRecord = { flags: number; data: Uint8Array }
export type RecordOpener = {
  /** The flags and data of a record, or null when it is not one, is too large or does not open. */
  open(record: Uint8Array): Promise<OpenedRecord | null>
}

export async function createRecordSealer(rawKey: Uint8Array): Promise<RecordSealer> {
  const key = await importKey(rawKey, 'encrypt')
  let sequence = 0
  return {
    async seal(flags, data) {
      if (data.byteLength + 1 > MAX_RECORD_PLAINTEXT) throw new RangeError('record too large')
      const iv = nonceFor(sequence)
      sequence += 1
      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: source(iv), additionalData: source(CHANNEL_LABEL) },
        key,
        source(concatBytes(Uint8Array.of(flags), data)),
      )
      return concatBytes(Uint8Array.of(TYPE_RECORD), new Uint8Array(sealed))
    },
  }
}

export async function createRecordOpener(rawKey: Uint8Array): Promise<RecordOpener> {
  const key = await importKey(rawKey, 'decrypt')
  let sequence = 0
  return {
    async open(record) {
      if (record.byteLength < 1 + 1 + TAG_BYTES || record[0] !== TYPE_RECORD) return null
      if (record.byteLength - 1 - TAG_BYTES > MAX_RECORD_PLAINTEXT) return null
      let plain: Uint8Array
      try {
        plain = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: source(nonceFor(sequence)), additionalData: source(CHANNEL_LABEL) },
            key,
            source(record.subarray(1)),
          ),
        )
      } catch {
        return null
      }
      sequence += 1
      const flags = plain[0]
      if ((flags & ~KNOWN_FLAGS) !== 0) return null
      return { flags, data: plain.subarray(1) }
    },
  }
}
