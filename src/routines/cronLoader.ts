/**
 * Holder of the cron expression parser (F-15), which is loaded at its first
 * use rather than with the worker. `loadedCronExpression` is the synchronous
 * read for callers that cannot wait.
 */

type CronExpressionModule = typeof import('./cronExpression')

let loadedModule: CronExpressionModule | null = null
let moduleLoad: Promise<CronExpressionModule> | null = null

/**
 * Loads the parser once. A failed load rejects and is not kept here, but the
 * browser keeps a failed fetch: later calls in the same worker reject too.
 */
export function loadCronExpression(): Promise<CronExpressionModule> {
  moduleLoad ??= import('./cronExpression').then(
    module => {
      loadedModule = module
      return module
    },
    error => {
      moduleLoad = null
      throw error
    },
  )
  return moduleLoad
}

/** The parser once a load has succeeded, else null. */
export function loadedCronExpression(): CronExpressionModule | null {
  return loadedModule
}
