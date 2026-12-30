/** Making a project folder on the computer, and only directly inside the chosen one (F-17). */
import { describe, expect, it, vi } from 'vitest'

import { createNewFolder, newFolderPlace } from '../browser/runtimeHub/newFolder'
import type { RuntimeContext } from '../browser/runtimeHub'
import { wireError } from '../browser/runtimeProtocol'
import { newFolderMaker, noteFolderUsed } from '../browser/webview/newFolderMaker'
import { isFolderName } from '../utils/folderName'

function computer(...there: string[]) {
  const made: string[] = []
  const request = vi.fn(async ({ action }: { action: string }, payload: { path?: string }) => {
    if (action === 'userHome') return { ok: true, result: '/home/ada' }
    if (action === 'exists') return { ok: true, result: there.includes(payload.path!) }
    if (action === 'mkdir') made.push(payload.path!)
    return { ok: true, result: undefined }
  })
  return { ctx: { homeDir: '', host: { request } } as unknown as RuntimeContext, made }
}

describe('where a new folder goes', () => {
  it('is Documents, or the home folder without one', async () => {
    expect(await newFolderPlace(computer('/home/ada/Documents').ctx)).toEqual({ parent: '/home/ada/Documents' })
    expect(await newFolderPlace(computer().ctx)).toEqual({ parent: '/home/ada' })
  })
})

describe('making it', () => {
  it('makes one folder inside the parent and answers its path', async () => {
    const { ctx, made } = computer('/work')
    expect(await createNewFolder(ctx, { parent: '/work', name: 'my app' })).toEqual({ path: '/work/my app' })
    expect(made).toEqual(['/work/my app'])
  })

  it.each([
    ['a name that is taken', '/work', 'api', 'conflict'],
    ['a parent that is not there', '/gone', 'api', 'not_found'],
    ['a relative parent', 'work', 'new', 'bad_payload'],
    ['a step up', '/work', '..', 'bad_payload'],
    ['a path for a name', '/work', 'a/b', 'bad_payload'],
  ])('refuses %s and makes nothing', async (_case, parent, name, code) => {
    const { ctx, made } = computer('/work', '/work/api')
    await expect(createNewFolder(ctx, { parent, name })).rejects.toMatchObject({ code })
    expect(made).toEqual([])
  })
})

it('hands a folder it made out again until a session works in it, and no other that is there', async () => {
  const there = new Set(['/work/theirs'])
  const request = vi.fn(async (_route: string, { parent, name }: { parent: string; name: string }) => {
    const path = `${parent}/${name}`
    if (there.has(path)) throw wireError('conflict', 'taken')
    there.add(path)
    return { path }
  })
  const maker = newFolderMaker(async () => ({ request }) as never, undefined)
  expect(await maker.make('/work', 'app')).toEqual({ path: '/work/app' })
  expect(await maker.make('/work', 'app'), 'no session could use it').toEqual({ path: '/work/app' })
  expect(await maker.make('/work', 'theirs')).toEqual({ failed: 'taken' })
  noteFolderUsed('/work/app')
  expect(await maker.make('/work', 'app')).toEqual({ failed: 'taken' })
})

it.each([
  ['My project', true], ['网站', true], ['a.b', true],
  ['', false], [' x', false], ['x.', false], ['..', false], ['a\\b', false], ['c:', false], ['NUL', false], ['com1.txt', false],
  ['x'.repeat(121), false], ['字'.repeat(85), true], ['字'.repeat(86), false], ['CONIN$', false], ['conout$.txt', false],
])('%j as the name of a folder: %s', (name, fits) => {
  expect(isFolderName(name)).toBe(fits)
})
