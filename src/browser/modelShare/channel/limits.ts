/** Largest plaintext of one record of the model sharing channel, flags byte included (F-47). */
export const MAX_RECORD_PLAINTEXT = 16 * 1024 * 1024
/** A record on the wire: its type byte, the plaintext and the tag. */
export const MAX_MESSAGE_BYTES = 1 + MAX_RECORD_PLAINTEXT + 16
