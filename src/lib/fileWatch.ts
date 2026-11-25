/**
 * The one way a pane learns that a file changed on disk.
 *
 * The viewer, the editor and anything added later share this, so "has this file
 * moved under me?" has a single answer. It polls `fs.stat` (metadata only,
 * never the content) rather than holding an OS watch per pane: a poll behaves
 * the same on local disks, network shares and files rewritten by a tool that
 * replaces them instead of modifying them, and a visible pane costs one tiny
 * IPC call a few times a second.
 *
 * The caller owns the baseline. It records the stamp of the version it is
 * showing, and the watcher reports whenever the disk no longer matches. That is
 * what lets the editor move its baseline forward after its own save, so saving
 * is never mistaken for an outside change.
 */

import { useEffect, useRef, type MutableRefObject } from "react";

import { fs, type FileStamp } from "./api";

export function sameStamp(a: FileStamp | null, b: FileStamp | null): boolean {
  if (a === null || b === null) return a === b;
  return a.size === b.size && a.modifiedMs === b.modifiedMs;
}

/** Stamp of a file, or null when it cannot be read (missing, locked, moved). */
export async function stampOf(path: string): Promise<FileStamp | null> {
  try {
    return await fs.stat(path);
  } catch {
    return null;
  }
}

/**
 * Poll `path` and call `onChange` when its stamp differs from `baseline.current`.
 *
 * `onChange(null)` means the file is gone or unreadable; it fires once per
 * disappearance, not on every tick. The callback must update `baseline.current`
 * (or reload, which does) or it will be called again on the next tick.
 */
export function useFileWatch(
  path: string,
  baseline: MutableRefObject<FileStamp | null>,
  onChange: (stamp: FileStamp | null) => void,
  intervalMs = 500,
): void {
  const handler = useRef(onChange);
  handler.current = onChange;

  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let busy = false;
    let reportedMissing = false;

    const tick = async () => {
      // A hidden window catches up on the first tick after it is shown,
      // because the comparison is against the baseline, not the last tick.
      if (busy || document.hidden) return;
      busy = true;
      try {
        const stamp = await stampOf(path);
        if (stopped) return;
        if (stamp === null) {
          if (!reportedMissing) {
            reportedMissing = true;
            handler.current(null);
          }
          return;
        }
        reportedMissing = false;
        if (!sameStamp(stamp, baseline.current)) handler.current(stamp);
      } finally {
        busy = false;
      }
    };

    const timer = window.setInterval(() => void tick(), intervalMs);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [path, baseline, intervalMs]);
}
