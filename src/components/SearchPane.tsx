import React, { useCallback, useEffect, useRef } from "react";

import { useWorkspace } from "../context/WorkspaceContext";
import type { ToolProps } from "../types";
import { registerFrameHandler } from "../lib/frameBus";
import {
  SEARCH_ACTIONS,
  searchRead,
  searchWrite,
  withDefaults,
  type SearchOpts,
} from "../lib/dsearchStore";
import { DSearchPanel } from "./DSearchPanel";

/**
 * The Search tool: the same dSearch panel the Explorer has, as its own frame
 * for people who want a standing hit list beside other work. The form and the
 * results are kept by `dsearchStore`, so neither is lost when the frame
 * remounts or opens a file.
 */
export const SearchPane: React.FC<ToolProps> = ({ frameId, context, setContext }) => {
  const { openFile } = useWorkspace();

  // Older frames stored the form as flat keys; read them once as defaults.
  // `searchDir` is where the frame was seeded (frameLocation); it is the default
  // folder, and a folder typed into the form overrides it.
  const seedDir: string = context?.searchDir ?? "";
  const opts: SearchOpts = withDefaults({
    query: context?.query ?? "",
    file: context?.file ?? "",
    regex: !!context?.regex,
    caseSensitive: !!context?.caseSensitive,
    ...(context?.dsearch ?? {}),
  });
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const seedDirRef = useRef(seedDir);
  seedDirRef.current = seedDir;

  const setOpts = useCallback(
    (patch: Partial<SearchOpts>) => setContext({ dsearch: { ...optsRef.current, ...patch } }),
    [setContext],
  );

  useEffect(
    () =>
      registerFrameHandler(frameId, {
        tool: "search",
        read: (options) => ({
          tool: "search",
          content: optsRef.current.query || optsRef.current.symbol,
          form: optsRef.current,
          search: searchRead(frameId, options),
        }),
        write: async (action, payload) => {
          const out = await searchWrite(frameId, action, payload, {
            fallbackDir: seedDirRef.current,
            getOpts: () => optsRef.current,
            setOpts: (o) => setContext({ dsearch: o }),
          });
          return out ?? { error: `unknown search action '${action}'`, available: SEARCH_ACTIONS };
        },
      }),
    [frameId, setContext],
  );

  return (
    <div className="h-full flex flex-col min-h-0" style={{ backgroundColor: "var(--dss-bg-panel)" }}>
      <DSearchPanel
        frameId={frameId}
        fallbackDir={seedDir}
        opts={opts}
        setOpts={setOpts}
        onOpen={(p, newFrame) => openFile(p, { newFrame, sourceFrameId: frameId })}
      />
    </div>
  );
};
