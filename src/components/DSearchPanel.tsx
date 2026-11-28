import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search, Square, X } from "lucide-react";

import { paths } from "../lib/api";
import {
  buildRequest,
  cancelSearch,
  clearSearch,
  runSearch,
  useSearchSession,
  type SearchOpts,
} from "../lib/dsearchStore";

/** Hits shown before "show more"; the list is a plain DOM, so keep it bounded. */
const PAGE = 400;

interface Props {
  /** Frame id: the search session is kept under it, so it outlives this panel. */
  frameId: string;
  /** Folder used when the "Folder" box is empty (the explorer's current folder). */
  fallbackDir: string;
  opts: SearchOpts;
  setOpts: (patch: Partial<SearchOpts>) => void;
  /** Open a hit. `newFrame` is true on Shift-click. */
  onOpen: (absPath: string, newFrame: boolean) => void;
}

const dim = { color: "var(--dss-text-dim)" } as const;

/**
 * The full dSearch form and hit list. Mounted by the Explorer (a Search toggle)
 * and by the Search frame, so there is one implementation of the controls and
 * of the results.
 */
export const DSearchPanel: React.FC<Props> = ({ frameId, fallbackDir, opts, setOpts, onOpen }) => {
  const session = useSearchSession(frameId);
  const [more, setMore] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const { busy, error, result, request } = session;

  const [localError, setLocalError] = useState<string | null>(null);

  const run = () => {
    const req = buildRequest(opts, fallbackDir, frameId);
    if (typeof req === "string") {
      setLocalError(req);
      return;
    }
    setLocalError(null);
    setShown(PAGE);
    void runSearch(frameId, req);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") run();
  };

  const check = (key: keyof SearchOpts, label: string, title?: string) => (
    <label className="flex items-center gap-1" title={title}>
      <input
        type="checkbox"
        checked={!!opts[key]}
        onChange={(e) => setOpts({ [key]: e.target.checked } as Partial<SearchOpts>)}
      />
      {label}
    </label>
  );

  const text = (key: keyof SearchOpts, placeholder: string, title: string, width?: number) => (
    <input
      className="dss-input"
      style={width ? { width } : undefined}
      placeholder={placeholder}
      title={title}
      value={String(opts[key])}
      onChange={(e) => setOpts({ [key]: e.target.value } as Partial<SearchOpts>)}
      onKeyDown={onKey}
    />
  );

  // Group hits by file, keeping dSearch's order.
  const groups = useMemo(() => {
    const out: { file: string; rows: NonNullable<typeof result>["matches"] }[] = [];
    const idx = new Map<string, number>();
    for (const m of result?.matches ?? []) {
      let i = idx.get(m.file);
      if (i === undefined) {
        i = out.length;
        idx.set(m.file, i);
        out.push({ file: m.file, rows: [] });
      }
      out[i].rows.push(m);
    }
    return out;
  }, [result]);

  const hitCount = useMemo(
    () => (result?.matches ?? []).filter((m) => m.is_match !== false).length,
    [result],
  );

  const base = request?.dir ?? "";
  const open = (rel: string, line: number | undefined, e?: React.MouseEvent) =>
    onOpen(paths.join(base, rel), !!e?.shiftKey, line);

  let budget = shown;
  const err = error ?? localError;

  return (
    <div className="h-full flex flex-col min-h-0">
      <div
        className="p-1.5 flex flex-col gap-1 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--dss-border-soft)" }}
      >
        {text("dir", fallbackDir ? `Folder (default: ${fallbackDir})` : "Folder to search", "Folder to search")}
        <div className="flex gap-1">
          <input
            className="dss-input flex-1"
            placeholder={opts.symbol.trim() ? "(symbol search active)" : "Search for"}
            disabled={!!opts.symbol.trim()}
            value={opts.query}
            onChange={(e) => setOpts({ query: e.target.value })}
            onKeyDown={onKey}
            autoFocus
          />
          {text("file", "*.*", "File wildcard, e.g. *.py", 70)}
          {busy ? (
            <button className="dss-button" onClick={() => void cancelSearch(frameId)} title="Stop; keeps the hits so far">
              <Square size={10} /> Stop
            </button>
          ) : (
            <button className="dss-button" onClick={run}>
              <Search size={11} /> Search
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]" style={dim}>
          {check("regex", "Regex")}
          {check("caseSensitive", "Match case")}
          {check("wholeWord", "Whole word")}
          {check("invert", "Invert")}
          {check("filesOnly", "Files only", "List only the files that contain a match")}
          {check("recursive", "Subfolders")}
          {check("hidden", "Hidden")}
          {check("skipBuild", "Skip build dirs", "Skip node_modules, target, dist, build, venv, __pycache__ — the biggest speed-up")}
        </div>
        <button
          className="flex items-center gap-1 text-[11px] self-start"
          style={{ background: "none", border: "none", cursor: "pointer", ...dim }}
          onClick={() => setMore((v) => !v)}
        >
          {more ? <ChevronDown size={10} /> : <ChevronRight size={10} />} More controls
        </button>
        {more && (
          <div className="flex flex-col gap-1">
            {text("symbol", "Symbol, e.g. def:register_*", "Find whole definitions: TYPE[:NAME] with TYPE def, class, function or all. Overrides the search text.")}
            <div className="flex gap-1">
              {text("context", "Context lines", "Lines shown around each hit")}
              {text("maxMatches", "Max per file", "Stop after this many hits in one file")}
            </div>
            <div className="flex gap-1">
              {text("maxSize", "Max size, e.g. 2M", "Skip files larger than this")}
              {text("timeoutSecs", "Time limit (s)", "Stop the search after this many seconds; 0 = no limit")}
            </div>
            {text("exclude", "Skip files, e.g. *.min.js, *.log", "Comma-separated file wildcards to skip")}
            {text("excludeDir", "Skip folders, e.g. vendor, .cache", "Comma-separated folder names to skip")}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto text-[11px]">
        {busy && (
          <div className="px-2 py-1" style={dim}>
            Searching… (Stop keeps what is found so far)
          </div>
        )}
        {err && (
          <div className="p-2 dss-selectable" style={{ color: "var(--dss-destructive)" }}>
            {err}
          </div>
        )}
        {result?.warnings.map((w, i) => (
          <div key={`w${i}`} className="px-2 py-0.5" style={{ color: "var(--dss-text-faint)" }}>
            {w}
          </div>
        ))}
        {result && (
          <div className="px-2 py-1 flex items-center gap-2">
            <span className="dss-label">
              {result.files.length > 0
                ? `${result.files.length} file${result.files.length === 1 ? "" : "s"}`
                : `${hitCount} match${hitCount === 1 ? "" : "es"} in ${groups.length} file${groups.length === 1 ? "" : "s"}`}
              {` · ${(result.elapsedMs / 1000).toFixed(1)}s`}
              {result.stopped === "cap" && " · cut at 5000 lines: narrow the search"}
              {result.stopped === "timeout" && " · stopped at the time limit: narrow the search or raise it"}
              {result.stopped === "cancelled" && " · stopped"}
            </span>
            <button
              className="dss-icon-button ml-auto"
              title="Clear results"
              onClick={() => clearSearch(frameId)}
            >
              <X size={11} />
            </button>
          </div>
        )}
        {groups.map((g) => {
          if (budget <= 0) return null;
          const rows = g.rows.slice(0, budget);
          budget -= rows.length + 1;
          return (
            <div key={g.file}>
              <button
                className="w-full text-left px-2 pt-1"
                style={{ background: "none", border: "none", cursor: "pointer", color: "var(--dss-accent)" }}
                title={`${g.file}\nClick opens it; Shift-click opens in a new frame`}
                onClick={(e) => open(g.file, e)}
              >
                {g.file}
                <span style={{ color: "var(--dss-text-faint)" }}> · {g.rows.length}</span>
              </button>
              {rows.map((m, i) => (
                <button
                  key={i}
                  id={`dsearch-line-${m.line ?? m.start_line}`}
                  className="w-full text-left pl-4 pr-2 py-px flex gap-2"
                  style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: m.is_match === false ? "var(--dss-text-faint)" : "var(--dss-text)",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "var(--dss-bg-input)")}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  onClick={(e) => open(g.file, m.line ?? m.start_line, e)}
                  title={m.content}
                >
                  <span style={{ color: "var(--dss-text-faint)", flexShrink: 0, minWidth: 30 }}>
                    {m.line ?? m.start_line ?? ""}
                    {m.end_line != null && m.end_line !== (m.line ?? m.start_line) ? `-${m.end_line}` : ""}
                  </span>
                  <span className="truncate">{m.content}</span>
                </button>
              ))}
            </div>
          );
        })}
        {result && result.matches.length > shown && (
          <button
            className="dss-button m-2"
            onClick={() => setShown((n) => n + PAGE)}
          >
            Show more ({result.matches.length - shown} left)
          </button>
        )}
        {result?.files.map((f, i) => (
          <button
            key={`f${i}`}
            className="w-full text-left px-2 py-0.5"
            style={{ background: "none", border: "none", cursor: "pointer", color: "var(--dss-accent)" }}
            onClick={(e) => open(f, undefined, e)}
          >
            {f}
          </button>
        ))}
        {result && result.matches.length === 0 && result.files.length === 0 && !err && (
          <div className="p-2" style={{ color: "var(--dss-text-faint)" }}>
            Nothing found in {base}.
          </div>
        )}
      </div>
    </div>
  );
};
