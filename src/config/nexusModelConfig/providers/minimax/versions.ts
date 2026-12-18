import { parseModelVersion, type ModelVersionInfo } from '../shared/modelVersions'

/** MiniMax ids read with the shared rule, except that the high-speed
 *  suffix, spelled `-highspeed` on the M2.x twins and `-Highspeed` from M4,
 *  always yields the one family key `MiniMax-M*-highspeed`: picker entries,
 *  tiers and stored picks of either spelling resolve within one family. */
export function parseMinimaxVersion(id: string): ModelVersionInfo {
  const info = parseModelVersion(id)
  return /-highspeed$/i.test(info.family)
    ? { ...info, family: info.family.replace(/-highspeed$/i, '-highspeed') }
    : info
}
