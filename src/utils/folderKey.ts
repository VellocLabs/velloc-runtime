/** Folder identity: separators and a trailing separator aside; case aside for drive paths. */
export function folderKey(path: string): string {
  const slashed = path.trim().replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')
  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed
}
