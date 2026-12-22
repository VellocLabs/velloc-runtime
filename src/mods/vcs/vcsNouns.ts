/** `$.vcs`, as nouns: each is the event of its name, asked by a mod (F-25). */
import { notSupported } from '../modNounKit'
import type { ModNounHost, NounMethod } from '../modNouns'
import type { ModVcs } from './modVcs'
import { vcsDiffInput, vcsIsolateInput, vcsPathInput, vcsReleaseInput, vcsStatusInput } from './vcsTypes'

function vcsOf(session: ModNounHost): ModVcs {
  return session.vcs ?? notSupported('$.vcs is not available: this session has no version control')
}

export const VCS_NOUNS: Record<string, NounMethod> = {
  detect: { raisesItself: true, run: (_e, { call, session }) => vcsOf(session).detect(call, vcsPathInput('detect', call.args, session.cwd())) },
  diff: { raisesItself: true, run: (_e, { call, session }) => vcsOf(session).diff(call, vcsDiffInput(call.args, session.cwd())) },
  isolate: { raisesItself: true, run: (_e, { call, session }) => vcsOf(session).isolate(call, vcsIsolateInput(call.args, session.cwd())) },
  list: { raisesItself: true, run: (_e, { call, session }) => vcsOf(session).list(call, vcsPathInput('list', call.args, session.cwd())) },
  status: { raisesItself: true, run: (_e, { call, session }) => vcsOf(session).status(call, vcsStatusInput(call.args, session.cwd())) },
  release: { raisesItself: true, run: (_e, { call, session }) => vcsOf(session).release(call, vcsReleaseInput(call.args, session.cwd())) },
}
