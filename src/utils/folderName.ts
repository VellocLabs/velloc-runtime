/** Names a folder cannot have on Windows, whatever follows the first dot. */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9]|lpt[0-9])(\..*)?$/i
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/
const MAX_LENGTH = 120
/** What a name may take up in UTF-8 on Linux and macOS. */
const MAX_BYTES = 255

/** Whether `name` can name one folder on every system: never a path, nor a step up. */
export function isFolderName(name: string): boolean {
  return name.length > 0
    && name.length <= MAX_LENGTH
    && new TextEncoder().encode(name).length <= MAX_BYTES
    && name === name.trim()
    && !name.endsWith('.')
    && !FORBIDDEN.test(name)
    && !RESERVED.test(name)
}
