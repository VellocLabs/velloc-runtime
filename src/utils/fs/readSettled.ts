/**
 * A read that failed for a reason other than absence (a file lock, an fs
 * bridge timeout) is tried again: a lock on a plugin's file must not read as
 * "no file there" and silently cost the session a skill (F-14).
 */
import { isFsNotFoundError } from '../fsTransportFailure'

export async function readSettled<T>(read: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read()
    } catch (error) {
      if (attempt >= attempts || isFsNotFoundError(error)) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}
