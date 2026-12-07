/**
 * Memoizes one derivation per source row: called again with the same row and an equal `key`,
 * it returns the object it derived before. Only the latest key per row is kept.
 *
 * Thread rows keep their identity across streaming updates; deriving the same copy again
 * would hand assistant-ui a new object and rebuild that row's clients (F-22).
 */
export function lastDerivation<V>(): (row: object, key: unknown, derive: () => V) => V {
  const cache = new WeakMap<object, { key: unknown; value: V }>()
  return (row, key, derive) => {
    const hit = cache.get(row)
    if (hit && Object.is(hit.key, key)) return hit.value
    const value = derive()
    cache.set(row, { key, value })
    return value
  }
}
