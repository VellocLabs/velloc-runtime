import { type FC, type FormEvent, useEffect, useId, useState } from "react";

import { useT } from "@/browser/webview/i18n";
import type { MessageKey } from "@/browser/webview/i18n/messages/en";
import type { NewFolderMaker } from "@/browser/webview/newFolderMaker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isFolderName } from "@/utils/folderName";

const PROBLEM_KEYS = {
  name: "newFolder.badName",
  taken: "newFolder.taken",
  other: "newFolder.failed",
} as const satisfies Record<string, MessageKey>;

/** Names a new folder and says where it goes; `onMade` gets its path (F-17). */
export const NewFolderDialog: FC<{
  maker: NewFolderMaker;
  onMade: (path: string) => void;
  onClose: () => void;
}> = ({ maker, onMade, onClose }) => {
  const t = useT();
  const nameId = useId();
  const aboutId = useId();
  const [name, setName] = useState(() => t("newFolder.defaultName"));
  const [parent, setParent] = useState<string | null>(null);
  const [placeFailed, setPlaceFailed] = useState(false);
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState<keyof typeof PROBLEM_KEYS | null>(null);
  useEffect(() => {
    let live = true;
    void maker.place().then((place) => {
      if (!live) return;
      setParent((picked) => picked ?? place);
      setPlaceFailed(place === null);
    });
    return () => {
      live = false;
    };
    // The place is proposed once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const change = async () => {
    const picked = await maker.pickPlace?.();
    if (!picked) return;
    setParent(picked);
    setProblem(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (making || parent === null) return;
    const wanted = name.trim();
    if (!isFolderName(wanted)) return setProblem("name");
    setMaking(true);
    setProblem(null);
    const made = await maker.make(parent, wanted);
    setMaking(false);
    if ("failed" in made) return setProblem(made.failed);
    onClose();
    onMade(made.path);
  };

  // Without a place nothing can be made, whatever the name.
  const shown = problem ?? (placeFailed && parent === null ? "other" : null);

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !making) onClose(); }}>
      <DialogContent data-testid="new-folder-dialog">
        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>{t("newFolder.title")}</DialogTitle>
            <DialogDescription>{t("newFolder.body")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="font-medium text-sm">{t("newFolder.name")}</label>
            <Input
              id={nameId}
              value={name}
              autoFocus
              autoComplete="off"
              disabled={making}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                setName(event.target.value);
                setProblem(null);
              }}
              aria-invalid={problem !== null}
              aria-describedby={shown ? aboutId : undefined}
              data-testid="new-folder-name"
            />
            {shown && (
              <p id={aboutId} role="alert" className="text-destructive text-xs" data-testid="new-folder-problem">
                {t(PROBLEM_KEYS[shown])}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium text-sm">{t("newFolder.place")}</span>
            <div className="flex items-center gap-2">
              <span
                className="min-w-0 flex-1 truncate rounded-md border bg-muted px-3 py-1.5 text-muted-foreground text-sm"
                title={parent ?? undefined}
                data-testid="new-folder-place"
              >
                {parent ?? "…"}
              </span>
              {maker.pickPlace && (
                <Button type="button" size="sm" variant="outline" disabled={making} onClick={() => void change()} data-testid="new-folder-change">
                  {t("newFolder.change")}
                </Button>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={making} onClick={onClose}>{t("thread.cancel")}</Button>
            <Button type="submit" size="sm" disabled={making || parent === null} data-testid="new-folder-create">
              {t("newFolder.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
