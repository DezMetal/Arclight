import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, FileCode, RefreshCw } from "lucide-react";

import { useWorkspace } from "../context/WorkspaceContext";
import type { ToolProps } from "../types";
import { fs, paths, errorText, type FileStamp } from "../lib/api";
import { stampOf, useFileWatch } from "../lib/fileWatch";
import { registerFrameHandler } from "../lib/frameBus";
import { Markdown } from "../lib/markdown";

type Kind = "image" | "pdf" | "markdown" | "html" | "audio" | "video" | "text" | "binary";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".ico", ".avif"]);
const AUDIO_EXT = new Set([".mp3", ".wav", ".ogg", ".oga", ".m4a", ".flac"]);
const VIDEO_EXT = new Set([".mp4", ".m4v", ".webm", ".mov"]);

function kindOf(path: string): Kind {
  const ext = paths.extname(path);
  if (IMAGE_EXT.has(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if ([".md", ".markdown", ".mdx"].includes(ext)) return "markdown";
  if ([".html", ".htm"].includes(ext)) return "html";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (VIDEO_EXT.has(ext)) return "video";
  return "text";
}

function clock(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/**
 * Renders a file instead of editing it: PDFs, images, Markdown, HTML, audio,
 * video, and plain text for everything else.
 *
 * It never writes. It watches the file through the shared `useFileWatch`, so a
 * viewer beside an editor (or beside an AI that is rewriting the file) shows
 * what is on disk within a fraction of a second, with no save step in between.
 */
export const ViewerPane: React.FC<ToolProps> = ({ frameId, context, setContext }) => {
  const { setFrameTool } = useWorkspace();
  const filePath: string = context.filePath ?? "";

  const [kind, setKind] = useState<Kind>("text");
  const [text, setText] = useState("");
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [fit, setFit] = useState(true);

  /** The stamp of the version on screen. The watcher compares disk to this. */
  const baseline = useRef<FileStamp | null>(null);
  /** Only the newest load may write state; a slow older read must not win. */
  const loadId = useRef(0);

  const load = useCallback(async (target: string) => {
    const id = ++loadId.current;
    const stale = () => id !== loadId.current;

    if (!target) {
      setBlobUrl(null);
      setText("");
      setError(null);
      setMissing(false);
      baseline.current = null;
      return;
    }

    // Stat first: a change that lands while the content is being read leaves
    // the baseline older than the disk, so the next tick reloads. Statting
    // after the read could record a newer stamp than the content shown.
    const stamp = await stampOf(target);
    if (stale()) return;
    if (stamp === null) {
      baseline.current = null;
      setMissing(true);
      setError(`${target} is not on disk`);
      return;
    }
    baseline.current = stamp;

    const next = kindOf(target);
    try {
      if (next === "text" || next === "markdown" || next === "html") {
        const file = await fs.read(target);
        if (stale()) return;
        if (next === "text" && file.content.includes("\u0000")) {
          setKind("binary");
          setText("");
          setBlobUrl(null);
        } else {
          setKind(next);
          setText(file.content);
          setBlobUrl(null);
        }
      } else {
        const bytes = await fs.readBytes(target);
        if (stale()) return;
        const url = URL.createObjectURL(
          new Blob([bytes], { type: MIME[paths.extname(target)] ?? "application/octet-stream" }),
        );
        setKind(next);
        setText("");
        setBlobUrl(url);
      }
      setError(null);
      setMissing(false);
      setUpdatedAt(new Date());
    } catch (err) {
      if (stale()) return;
      setError(errorText(err));
    }
  }, []);

  // Free each object URL when it is replaced or the pane goes away.
  useEffect(() => {
    if (!blobUrl) return;
    return () => URL.revokeObjectURL(blobUrl);
  }, [blobUrl]);

  useEffect(() => {
    setFit(true);
    void load(filePath);
  }, [filePath, load]);

  useFileWatch(filePath, baseline, (stamp) => {
    if (stamp === null) {
      // Keep what is on screen; say plainly that the file is gone.
      baseline.current = null;
      setMissing(true);
      setError(`${filePath} is no longer on disk`);
      return;
    }
    void load(filePath);
  });

  const baseDir = useMemo(() => (filePath ? paths.dirname(filePath) : ""), [filePath]);

  // --- control API surface -------------------------------------------------
  useEffect(() => {
    return registerFrameHandler(frameId, {
      tool: "viewer",

      read: () => ({
        tool: "viewer",
        filePath,
        kind,
        content: kind === "markdown" || kind === "text" || kind === "html" ? text : undefined,
        missing,
        updatedAt: updatedAt?.toISOString() ?? null,
        error,
      }),

      write: async (action, payload) => {
        switch (action) {
          case "open": {
            const target = String(payload.path ?? "");
            if (!target) return { error: "path is required" };
            setContext({ filePath: target });
            return { ok: true, filePath: target };
          }
          case "reload":
            await load(filePath);
            return { ok: true };
          default:
            return { error: `unknown viewer action '${action}'`, available: ["open", "reload"] };
        }
      },
    });
  }, [frameId, filePath, kind, text, missing, updatedAt, error, load, setContext]);

  const renderBody = () => {
    if (!filePath) {
      return <Empty>open a file from the explorer to view it here</Empty>;
    }
    if (error && !blobUrl && !text && kind !== "binary") {
      return <Empty danger>{error}</Empty>;
    }

    switch (kind) {
      case "image":
        return blobUrl ? (
          <div className="h-full w-full overflow-auto flex" style={{ padding: 8 }}>
            <img
              src={blobUrl}
              alt={paths.basename(filePath)}
              onClick={() => setFit((v) => !v)}
              title={fit ? "Click for actual size" : "Click to fit"}
              style={{
                margin: "auto",
                cursor: fit ? "zoom-in" : "zoom-out",
                ...(fit ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" } : {}),
              }}
            />
          </div>
        ) : null;

      case "pdf":
        return blobUrl ? (
          <iframe
            key={blobUrl}
            title={paths.basename(filePath)}
            src={blobUrl}
            style={{ width: "100%", height: "100%", border: "none", backgroundColor: "#fff" }}
          />
        ) : null;

      case "html":
        // No `allow-scripts`: a page being previewed cannot run code in the app.
        return (
          <iframe
            title={paths.basename(filePath)}
            sandbox=""
            srcDoc={text}
            style={{ width: "100%", height: "100%", border: "none", backgroundColor: "#fff" }}
          />
        );

      case "audio":
        return blobUrl ? (
          <div className="h-full flex items-center justify-center p-4">
            <audio key={blobUrl} src={blobUrl} controls style={{ width: "100%" }} />
          </div>
        ) : null;

      case "video":
        return blobUrl ? (
          <video
            key={blobUrl}
            src={blobUrl}
            controls
            style={{ width: "100%", height: "100%", backgroundColor: "#000" }}
          />
        ) : null;

      case "markdown":
        return (
          <div
            className="h-full overflow-auto dss-selectable"
            style={{ padding: "12px 18px", color: "var(--dss-text)", lineHeight: 1.6 }}
          >
            <Markdown
              source={text}
              baseDir={baseDir}
              onOpenPath={(target) => setContext({ filePath: target })}
            />
          </div>
        );

      case "binary":
        return (
          <Empty>
            no preview for this file type — use the open-with-system-app button above
          </Empty>
        );

      default:
        return (
          <pre
            className="h-full overflow-auto dss-selectable"
            style={{
              margin: 0,
              padding: "8px 12px",
              fontFamily: "var(--dss-font-mono)",
              fontSize: 12,
              color: "var(--dss-text)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {text}
          </pre>
        );
    }
  };

  return (
    <div
      className="h-full flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--dss-bg-panel)" }}
    >
      <header
        className="dss-chrome flex items-center justify-between gap-2 px-2 py-1 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--dss-border-soft)" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="truncate text-[11px]"
            style={{
              fontFamily: "var(--dss-font-mono)",
              color: filePath ? "var(--dss-text)" : "var(--dss-text-faint)",
            }}
            title={filePath}
          >
            {filePath ? paths.basename(filePath) : "no file open"}
          </span>
          {filePath && (
            <span
              className="w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{
                backgroundColor: missing ? "var(--dss-destructive)" : "var(--dss-accent)",
              }}
              title={
                missing
                  ? "File is no longer on disk"
                  : `Live: follows the file on disk${updatedAt ? ` (updated ${clock(updatedAt)})` : ""}`
              }
            />
          )}
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          {updatedAt && !missing && (
            <span className="dss-label hidden sm:inline" style={{ fontSize: 9 }}>
              {clock(updatedAt)}
            </span>
          )}
          <button
            className="dss-icon-button"
            title="Reload from disk"
            disabled={!filePath}
            onClick={() => void load(filePath)}
          >
            <RefreshCw size={11} />
          </button>
          <button
            className="dss-icon-button"
            title="Edit this file in this frame"
            disabled={!filePath}
            onClick={() => setFrameTool(frameId, "editor")}
          >
            <FileCode size={11} />
          </button>
          <button
            className="dss-icon-button"
            title="Open with system app"
            disabled={!filePath}
            onClick={() =>
              filePath && fs.openExternal(filePath).catch((e) => setError(errorText(e)))
            }
          >
            <ExternalLink size={11} />
          </button>
        </div>
      </header>

      {error && (blobUrl || text) && (
        <div
          className="px-2 py-1 text-[11px] flex-shrink-0 dss-selectable"
          style={{ color: "var(--dss-destructive)", backgroundColor: "var(--dss-bg-input)" }}
        >
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-hidden">{renderBody()}</div>
    </div>
  );
};

const Empty: React.FC<{ children: React.ReactNode; danger?: boolean }> = ({
  children,
  danger,
}) => (
  <div
    className="h-full flex items-center justify-center text-[11px] px-4 text-center dss-selectable"
    style={{ color: danger ? "var(--dss-destructive)" : "var(--dss-text-faint)" }}
  >
    {children}
  </div>
);
