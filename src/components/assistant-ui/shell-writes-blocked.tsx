import { cn } from "@/lib/utils";
import { useT } from "@/browser/webview/i18n";
import {
  GUARD_REFUSED_PATH_LIMIT,
  type ShellGuardRefusals,
} from "../../shellGuard/guardRefusals";

/** A shell call's "N writes blocked" under the write guard (F-45 G26), for
 *  the collapsed card or plan row; nothing when no write was refused. */
export function useShellWritesBlockedNotice(
  count: number | null | undefined,
): string | undefined {
  const t = useT();
  if (!count || count <= 0) return undefined;
  return count === 1
    ? t("toolDetail.writesBlockedOne")
    : t("toolDetail.writesBlockedMany", { count });
}

/** A shell call's refused writes, expanded (F-45 G26): the paths the host
 *  listed and, when its list is full, how many more writes it refused
 *  (below the cap every path is listed). */
export function ShellWritesBlocked({
  refusals,
  className,
}: {
  refusals: ShellGuardRefusals;
  className?: string;
}) {
  const t = useT();
  const more =
    refusals.paths.length >= GUARD_REFUSED_PATH_LIMIT
      ? refusals.count - refusals.paths.length
      : 0;
  return (
    <div
      data-slot="shell-writes-blocked"
      className={cn("aui-shell-writes-blocked", className)}
    >
      <p className="mb-2 font-semibold">{t("toolDetail.writesBlockedLabel")}</p>
      <ul className="flex flex-col gap-0.5 font-mono text-code break-all">
        {refusals.paths.map((path, index) => (
          <li key={`${index}:${path}`}>{path}</li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="mt-1 text-muted-foreground">
          {more === 1
            ? t("toolDetail.writesBlockedMoreOne")
            : t("toolDetail.writesBlockedMoreMany", { count: more })}
        </p>
      ) : null}
    </div>
  );
}
