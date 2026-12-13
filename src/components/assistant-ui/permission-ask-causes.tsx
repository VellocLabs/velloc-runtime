import { useT } from '@/browser/webview/i18n'
import type { PermissionAskCause } from '@/runtime/RuntimeTypes'

/**
 * Why an ask appeared: one line per cause, in the order given (F-13).
 * Security: rule text, paths and command lines come from settings and the
 * model's call; they are rendered as text only.
 */
export function PermissionAskCauses({ causes }: { causes?: readonly PermissionAskCause[] }) {
  const t = useT()
  const joined = (values: readonly string[]) => values.join(t('permission.causeListSeparator'))
  if (!causes || causes.length === 0) return null
  const lineOf = (cause: PermissionAskCause): string => {
    switch (cause.kind) {
      case 'rule':
        return t(cause.managed ? 'permission.causeManagedRule' : 'permission.causeRule', { rule: cause.rule })
      case 'nested-line':
        return t('permission.causeNestedLine', { lines: joined(cause.lines) })
      case 'outside-paths':
        return t('permission.causeOutsidePaths', { paths: joined(cause.paths) })
      case 'runtime-paths':
        return t('permission.causeRuntimePaths', { names: joined(cause.names) })
      case 'writes-after-cd':
        return t('permission.causeWritesAfterCd')
      case 'relative-read-after-cd':
        return t('permission.causeRelativeReadAfterCd')
    }
  }
  return (
    <ul data-slot="permission-causes" className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {causes.map((cause, index) => (
        <li key={index} data-slot="permission-cause" data-cause={cause.kind} className="break-words">
          {lineOf(cause)}
        </li>
      ))}
    </ul>
  )
}
