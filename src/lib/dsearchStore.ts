/**
 * dSearch sessions: one per frame, held OUTSIDE React.
 *
 * Results used to live in `useState` inside the Search pane, so opening a file
 * (which can switch this frame's tool, or remount it after a layout change)
 * threw the hit list away, and a search still running was abandoned. A session
 * here survives the pane unmounting; the pane just subscribes to it.
 *
 * This is also the one place the UI and the control API share: the Explorer
 * panel, the Search frame and the `search` frame actions all go through
 * `runSearch` / `cancelSearch` / `searchWrite`, so an agent drives exactly the
 * search the user sees.
 */

import { useSyncExternalStore } from "react";
import { dsearch, dsearchCancel, errorText, type DSearchRequest, type DSearchResult } from "./api";

/** The search form. Stored in the frame's context so it is remembered. */
export interface SearchOpts {
  /** Folder to search. Empty = the folder the frame is at. */
  dir: string;
  query: string;
  /** `TYPE[:NAME]` symbol search, e.g. `def:register_*`. Overrides `query`. */
  symbol: string;
  /** File wildcard, e.g. `*.py`. Empty = all files. */
  file: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  invert: boolean;
  hidden: boolean;
  filesOnly: boolean;
  recursive: boolean;
  /** Skip node_modules, target, dist, build, venv, __pycache__. The main speed-up. */
  skipBuild: boolean;
  /** Lines of context around each hit. Empty = none. */
  context: string;
  /** Stop after this many hits per file. Empty = no limit. */
  maxMatches: string;
  /** Skip files larger than this, e.g. `2M`. */
  maxSize: string;
  /** Comma-separated file wildcards to skip. */
  exclude: string;
  /** Comma-separated folder names to skip. */
  excludeDir: string;
  /** Stop after this many seconds. */
  timeoutSecs: string;
}

export const DEFAULT_OPTS: SearchOpts = {
  dir: "",
  query: "",
  symbol: "",
  file: "",
  regex: false,
  caseSensitive: false,
  wholeWord: false,
  invert: false,
  hidden: false,
  filesOnly: false,
  recursive: true,
  skipBuild: true,
  context: "",
  maxMatches: "",
  maxSize: "",
  exclude: "",
  excludeDir: "",
  timeoutSecs: "60",
};

export const BUILD_DIRS = ["node_modules", "target", "dist", "build", "venv", ".venv", "__pycache__"];

const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

const num = (s: string): number | undefined => {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
};

/** Merge stored/partial options over the defaults. */
export function withDefaults(stored: Partial<SearchOpts> | undefined): SearchOpts {
  return { ...DEFAULT_OPTS, ...(stored ?? {}) };
}

/** Turn the form into the backend request. Returns an error text if it cannot run. */
export function buildRequest(
  opts: SearchOpts,
  fallbackDir: string,
  runId: string,
): DSearchRequest | string {
  const dir = (opts.dir.trim() || fallbackDir).trim();
  if (!dir) return "Enter the folder to search.";
  const symbol = opts.symbol.trim();
  if (!symbol && !opts.query.trim() && !opts.filesOnly) {
    return "Enter text or a symbol to search for.";
  }
  const excludeDir = [...list(opts.excludeDir), ...(opts.skipBuild ? BUILD_DIRS : [])];
  return {
    dir,
    query: symbol ? undefined : opts.query,
    symbol: symbol || undefined,
    file: opts.file.trim() || undefined,
    recursive: opts.recursive,
    regex: opts.regex,
    caseSensitive: opts.caseSensitive,
    wholeWord: opts.wholeWord,
    invert: opts.invert,
    hidden: opts.hidden,
    filesOnly: opts.filesOnly,
    context: num(opts.context),
    maxMatches: num(opts.maxMatches),
    maxSize: opts.maxSize.trim() || undefined,
    exclude: list(opts.exclude),
    excludeDir,
    runId,
    timeoutSecs: num(opts.timeoutSecs),
  };
}

export interface SearchSession {
  busy: boolean;
  error: string | null;
  result: DSearchResult | null;
  /** The request that produced `result`; hits are relative to its `dir`. */
  request: DSearchRequest | null;
  startedAt: number;
}

const EMPTY: SearchSession = { busy: false, error: null, result: null, request: null, startedAt: 0 };

const sessions = new Map<string, SearchSession>();
const listeners = new Set<() => void>();
/** Latest run number per frame; an older run finishing late must not overwrite a newer one. */
const runs = new Map<string, number>();

function put(key: string, patch: Partial<SearchSession>) {
  sessions.set(key, { ...(sessions.get(key) ?? EMPTY), ...patch });
  listeners.forEach((l) => l());
}

export function getSession(key: string): SearchSession {
  return sessions.get(key) ?? EMPTY;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useSearchSession(key: string): SearchSession {
  return useSyncExternalStore(subscribe, () => getSession(key));
}

/** Start a search for this frame. Resolves when it ends; never throws. */
export async function runSearch(key: string, request: DSearchRequest): Promise<SearchSession> {
  const n = (runs.get(key) ?? 0) + 1;
  runs.set(key, n);
  put(key, { busy: true, error: null, startedAt: Date.now() });
  try {
    const result = await dsearch({ ...request, runId: key });
    if (runs.get(key) === n) put(key, { busy: false, result, request, error: null });
  } catch (err) {
    if (runs.get(key) === n) {
      // Keep the previous hits on screen: a failed search is not a reason to lose them.
      put(key, { busy: false, error: errorText(err) });
    }
  }
  return getSession(key);
}

/** Stop this frame's running search. The hits found so far are kept. */
export async function cancelSearch(key: string): Promise<boolean> {
  return dsearchCancel(key).catch(() => false);
}

export function clearSearch(key: string) {
  runs.set(key, (runs.get(key) ?? 0) + 1);
  void cancelSearch(key);
  sessions.delete(key);
  listeners.forEach((l) => l());
}

/** Drop a closed frame's session. */
export function forgetSearch(key: string) {
  clearSearch(key);
  runs.delete(key);
}

// --- control API surface ------------------------------------------------------
//
// Shared by every tool that can search (Explorer, Search frame), so the actions
// and the read shape are identical wherever the frame is showing.

export const SEARCH_ACTIONS = ["search", "searchCancel", "searchClear"];

/** What a read returns about this frame's search. */
export function searchRead(key: string, options?: Record<string, unknown>) {
  const s = getSession(key);
  const limit = Math.max(0, Math.min(5000, Number(options?.limit ?? 200) || 200));
  const r = s.result;
  return {
    busy: s.busy,
    error: s.error,
    dir: s.request?.dir ?? null,
    query: s.request?.symbol ?? s.request?.query ?? null,
    count: r ? r.matches.length + r.files.length : 0,
    truncated: r?.truncated ?? false,
    stopped: r?.stopped ?? null,
    elapsedMs: r?.elapsedMs ?? null,
    warnings: r?.warnings ?? [],
    /** Hits are relative to `dir`. First `limit` only; pass `?limit=N` for more. */
    matches: r ? r.matches.slice(0, limit) : [],
    files: r ? r.files.slice(0, limit) : [],
  };
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
const bool = (v: unknown) => (v === undefined ? undefined : v === true || v === "true");

/**
 * Handle a search action. Returns `undefined` when `action` is not a search
 * action, so the caller can fall through to its own.
 *
 * `search` fills the visible form from the payload (so the user sees what the
 * agent asked for), runs it, and waits up to ~8s -- the control API gives up on
 * a call after 10s -- then returns the hits, or `busy: true` to be read later.
 */
export async function searchWrite(
  key: string,
  action: string,
  payload: Record<string, unknown>,
  ctx: {
    fallbackDir: string;
    getOpts: () => SearchOpts;
    setOpts: (o: SearchOpts) => void;
  },
): Promise<unknown | undefined> {
  switch (action) {
    case "search": {
      const o = ctx.getOpts();
      const next: SearchOpts = {
        ...o,
        dir: str(payload.dir) ?? o.dir,
        query: str(payload.query) ?? "",
        symbol: str(payload.symbol) ?? "",
        file: str(payload.file) ?? o.file,
        regex: bool(payload.regex) ?? false,
        caseSensitive: bool(payload.caseSensitive) ?? false,
        wholeWord: bool(payload.wholeWord) ?? false,
        invert: bool(payload.invert) ?? false,
        hidden: bool(payload.hidden) ?? false,
        filesOnly: bool(payload.filesOnly) ?? false,
        recursive: bool(payload.recursive) ?? true,
        skipBuild: bool(payload.skipBuild) ?? o.skipBuild,
        context: str(payload.context) ?? "",
        maxMatches: str(payload.maxMatches) ?? "",
        maxSize: str(payload.maxSize) ?? "",
        exclude: Array.isArray(payload.exclude) ? payload.exclude.join(",") : (str(payload.exclude) ?? ""),
        excludeDir: Array.isArray(payload.excludeDir)
          ? payload.excludeDir.join(",")
          : (str(payload.excludeDir) ?? ""),
        timeoutSecs: str(payload.timeoutSecs) ?? o.timeoutSecs,
      };
      ctx.setOpts(next);
      const req = buildRequest(next, ctx.fallbackDir, key);
      if (typeof req === "string") return { error: req };
      const run = runSearch(key, req);
      const settled = await Promise.race([
        run.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 8000)),
      ]);
      const out = searchRead(key, { limit: payload.limit });
      return { ok: true, running: !settled, ...out };
    }
    case "searchCancel":
      return { ok: true, cancelled: await cancelSearch(key) };
    case "searchClear":
      clearSearch(key);
      return { ok: true };
    default:
      return undefined;
  }
}
