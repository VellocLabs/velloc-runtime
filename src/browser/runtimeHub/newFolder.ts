/**
 * A new project folder on the computer (F-17).
 * Security: `parent` must be an existing absolute folder and `name` a single
 * folder name, so the result is always directly inside `parent`; a name that is
 * taken is refused, so nothing existing is handed out as new.
 */
import { isFolderName } from '../../utils/folderName'
import { isAbsoluteRuntimePath, joinRuntimePath } from '../../utils/runtimePaths'
import { wireError, type NewFolder, type NewFolderPlace, type WorkspaceCreateFolderPayload } from '../runtimeProtocol'
import { callHostFs, hostOf, resolveHostHome } from './hostFs'
import type { RuntimeContext } from './types'

/** Documents where the person has it, else the home folder. */
export async function newFolderPlace(ctx: RuntimeContext): Promise<NewFolderPlace> {
  const home = await resolveHostHome(ctx)
  const documents = joinRuntimePath(home, 'Documents')
  const there = await callHostFs<boolean>(hostOf(ctx), 'exists', { path: documents }).catch(() => false)
  return { parent: there ? documents : home }
}

export async function createNewFolder(
  ctx: RuntimeContext,
  { parent, name }: WorkspaceCreateFolderPayload,
): Promise<NewFolder> {
  if (!isAbsoluteRuntimePath(parent)) throw wireError('bad_payload', 'createFolder needs an absolute parent')
  if (!isFolderName(name)) throw wireError('bad_payload', 'createFolder needs a folder name')
  const host = hostOf(ctx)
  if (!(await callHostFs<boolean>(host, 'exists', { path: parent }))) {
    throw wireError('not_found', 'the parent folder does not exist')
  }
  const path = joinRuntimePath(parent, name)
  if (await callHostFs<boolean>(host, 'exists', { path })) throw wireError('conflict', 'the folder already exists')
  await callHostFs(host, 'mkdir', { path })
  return { path }
}
