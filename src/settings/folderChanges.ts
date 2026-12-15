/** Comparing the folder lists of an environment (F-9). */
import { folderKey } from './projectEnvironment'

/** Whether `path` names one of `folders` (separators aside; case aside for drive paths). */
export function hasFolder(folders: readonly string[], path: string): boolean {
  const key = folderKey(path)
  return folders.some(folder => folderKey(folder) === key)
}

/** The folders added and removed, going from `before` to `after`. */
export function folderChanges(
  before: readonly string[],
  after: readonly string[],
): { added: string[]; removed: string[] } {
  return {
    added: after.filter(path => !hasFolder(before, path)),
    removed: before.filter(path => !hasFolder(after, path)),
  }
}
