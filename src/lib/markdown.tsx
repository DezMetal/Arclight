/**
 * A small Markdown renderer for the viewer.
 *
 * It builds React elements directly and never injects HTML, so a hostile
 * document cannot run script in the app window. Raw HTML inside Markdown is
 * shown as text, not interpreted. It covers what notes and READMEs actually
 * use: headings, paragraphs, emphasis, inline and fenced code, links, images,
 * block quotes, nested lists with task boxes, tables and rules.
 */

import React, { useEffect, useState } from "react";

import { fs, paths } from "./api";

export interface MarkdownProps {
  source: string;
  /** Folder of the document, so relative images and links resolve beside it. */
  baseDir: string;
  /** Called when a relative link to a local file is clicked. */
  onOpenPath?: (path: string) => void;
}

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isRemote(url: string): boolean {
  return /^https?:\/\//i.test(url) || url.startsWith("data:image/");
}

/** Strip a #fragment or ?query and decode %20 so a relative link is a path. */
function localPath(baseDir: string, url: string): string {
  const clean = url.split("#")[0].split("?")[0];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // keep the raw text when it is not valid percent-encoding
  }
  return paths.resolve(baseDir, decoded);
}

/** An image that may live on disk: relative sources are read through the backend. */
const MdImage: React.FC<{ src: string; alt: string; baseDir: string }> = ({
  src,
  alt,
  baseDir,
}) => {
  const [url, setUrl] = useState<string | null>(isRemote(src) ? src : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (isRemote(src)) {
      setUrl(src);
      setFailed(false);
      return;
    }
    if (SCHEME.test(src)) {
      setFailed(true);
      return;
    }
    let cancelled = false;
    let made: string | null = null;
    setFailed(false);
    const file = localPath(baseDir, src);
    fs.readBytes(file)
      .then((bytes) => {
        if (cancelled) return;
        const mime = IMAGE_MIME[paths.extname(file)] ?? "application/octet-stream";
        made = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setUrl(made);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [src, baseDir]);

  if (failed || !url) {
    return (
      <span style={{ color: "var(--dss-text-faint)" }}>
        [{failed ? "image not found" : "loading image"}: {alt || src}]
      </span>
    );
  }
  return <img src={url} alt={alt} style={{ maxWidth: "100%" }} />;
};

// --- inline ----------------------------------------------------------------

// One alternation, earliest match wins. Groups:
//  1 code | 2,3 image alt,src | 4,5 link text,href | 6/7 bold | 8 strike
//  9/10 italic | 11 bare url
const INLINE =
  /`([^`]+)`|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\*(.+?)\*|(?<![\w])_(.+?)_(?![\w])|(https?:\/\/[^\s<)]+)/g;

interface InlineCtx {
  baseDir: string;
  onOpenPath?: (path: string) => void;
}

function inline(text: string, ctx: InlineCtx, keyPrefix = "i"): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  const re = new RegExp(INLINE.source, "g");

  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyPrefix}${n++}`;

    if (m[1] !== undefined) {
      out.push(
        <code key={key} style={codeStyle}>
          {m[1]}
        </code>,
      );
    } else if (m[3] !== undefined) {
      out.push(<MdImage key={key} src={m[3]} alt={m[2]} baseDir={ctx.baseDir} />);
    } else if (m[5] !== undefined) {
      out.push(link(key, m[5], inline(m[4], ctx, `${key}.`), ctx));
    } else if (m[6] !== undefined || m[7] !== undefined) {
      out.push(<strong key={key}>{inline(m[6] ?? m[7], ctx, `${key}.`)}</strong>);
    } else if (m[8] !== undefined) {
      out.push(<del key={key}>{inline(m[8], ctx, `${key}.`)}</del>);
    } else if (m[9] !== undefined || m[10] !== undefined) {
      out.push(<em key={key}>{inline(m[9] ?? m[10], ctx, `${key}.`)}</em>);
    } else if (m[11] !== undefined) {
      out.push(link(key, m[11], m[11], ctx));
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function link(key: string, href: string, label: React.ReactNode, ctx: InlineCtx): React.ReactNode {
  const remote = /^(https?:|mailto:)/i.test(href);
  const local = !remote && !SCHEME.test(href) && !href.startsWith("#");
  return (
    <a
      key={key}
      href={remote ? href : undefined}
      title={href}
      style={{ color: "var(--dss-accent)", textDecoration: "underline", cursor: "pointer" }}
      onClick={(e) => {
        // The app window must never navigate away from itself.
        e.preventDefault();
        if (local && ctx.onOpenPath) ctx.onOpenPath(localPath(ctx.baseDir, href));
      }}
    >
      {label}
    </a>
  );
}

const codeStyle: React.CSSProperties = {
  fontFamily: "var(--dss-font-mono)",
  fontSize: "0.92em",
  padding: "1px 4px",
  backgroundColor: "var(--dss-bg-input)",
  border: "1px solid var(--dss-border-soft)",
};

// --- blocks ----------------------------------------------------------------

const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((c) => c.trim());
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    LIST_ITEM.test(line) ||
    /^\s*>/.test(line) ||
    (line.includes("|") && next !== undefined && TABLE_SEP.test(next))
  );
}

function blocks(lines: string[], ctx: InlineCtx, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let i = 0;
  let n = 0;
  const nextKey = () => `${keyPrefix}${n++}`;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${marker}{${fence[1].length},}\\s*$`).test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++; // closing fence
      out.push(
        <pre
          key={nextKey()}
          style={{
            ...codeStyle,
            display: "block",
            padding: "8px 10px",
            overflowX: "auto",
            margin: "0 0 12px",
            lineHeight: 1.45,
          }}
        >
          <code>{body.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      const sizes = [0, 1.7, 1.4, 1.2, 1.05, 1, 0.95];
      const Tag = `h${level}` as "h1";
      out.push(
        <Tag
          key={nextKey()}
          style={{
            fontSize: `${sizes[level]}em`,
            fontWeight: 700,
            color: "var(--dss-text)",
            margin: "16px 0 8px",
            paddingBottom: level <= 2 ? 4 : 0,
            borderBottom: level <= 2 ? "1px solid var(--dss-border-soft)" : "none",
          }}
        >
          {inline(heading[2], ctx)}
        </Tag>,
      );
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push(
        <hr
          key={nextKey()}
          style={{ border: "none", borderTop: "1px solid var(--dss-border)", margin: "14px 0" }}
        />,
      );
      i++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(
        <blockquote
          key={nextKey()}
          style={{
            margin: "0 0 12px",
            padding: "2px 12px",
            borderLeft: "3px solid var(--dss-accent)",
            color: "var(--dss-text-dim)",
          }}
        >
          {blocks(quoted, ctx, `${keyPrefix}q${n}.`)}
        </blockquote>,
      );
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const cell: React.CSSProperties = {
        border: "1px solid var(--dss-border-soft)",
        padding: "4px 8px",
        textAlign: "left",
      };
      out.push(
        <div key={nextKey()} style={{ overflowX: "auto", margin: "0 0 12px" }}>
          <table style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr>
                {head.map((c, ci) => (
                  <th
                    key={ci}
                    style={{ ...cell, backgroundColor: "var(--dss-bg-surface)", fontWeight: 700 }}
                  >
                    {inline(c, ctx, `th${ci}.`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {head.map((_, ci) => (
                    <td key={ci} style={cell}>
                      {inline(r[ci] ?? "", ctx, `td${ri}.${ci}.`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const result = list(lines, i, ctx, nextKey());
      out.push(result.node);
      i = result.next;
      continue;
    }

    // Paragraph: runs until a blank line or the start of another block.
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      (para.length === 0 || !startsBlock(lines[i], lines[i + 1]))
    ) {
      para.push(lines[i].trim());
      i++;
    }
    out.push(
      <p key={nextKey()} style={{ margin: "0 0 12px" }}>
        {inline(para.join(" "), ctx)}
      </p>,
    );
  }
  return out;
}

/** One list at one indent level; deeper-indented items become nested lists. */
function list(
  lines: string[],
  start: number,
  ctx: InlineCtx,
  key: string,
): { node: React.ReactNode; next: number } {
  const first = LIST_ITEM.exec(lines[start])!;
  const indent = first[1].replace(/\t/g, "    ").length;
  const ordered = /\d/.test(first[2]);
  const items: React.ReactNode[] = [];
  let i = start;

  while (i < lines.length) {
    const m = LIST_ITEM.exec(lines[i]);
    if (!m) break;
    const here = m[1].replace(/\t/g, "    ").length;
    if (here < indent) break;

    if (here > indent) {
      // Deeper than the current list: nest under the previous item.
      const nested = list(lines, i, ctx, `${key}.${i}`);
      items.push(<li key={`${key}n${i}`} style={{ listStyle: "none" }}>{nested.node}</li>);
      i = nested.next;
      continue;
    }

    let text = m[3];
    let box: React.ReactNode = null;
    const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
    if (task) {
      box = (
        <input
          type="checkbox"
          checked={task[1] !== " "}
          readOnly
          disabled
          style={{ marginRight: 6 }}
        />
      );
      text = task[2];
    }
    items.push(
      <li key={`${key}i${i}`} style={task ? { listStyle: "none", marginLeft: -18 } : undefined}>
        {box}
        {inline(text, ctx, `${key}.${i}.`)}
      </li>,
    );
    i++;
  }

  const Tag = ordered ? "ol" : "ul";
  return {
    node: (
      <Tag key={key} style={{ margin: "0 0 12px", paddingLeft: 22 }}>
        {items}
      </Tag>
    ),
    next: i,
  };
}

export const Markdown: React.FC<MarkdownProps> = ({ source, baseDir, onOpenPath }) => {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  // YAML front matter is metadata, not prose.
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) lines.splice(0, end + 1);
  }
  return <>{blocks(lines, { baseDir, onOpenPath }, "b")}</>;
};
