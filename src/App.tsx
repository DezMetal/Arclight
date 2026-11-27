import React, { useEffect } from "react";
import { WorkspaceProvider, useWorkspace } from "./context/WorkspaceContext";
import { LayoutManager } from "./components/LayoutManager";
import { FileExplorerPane } from "./components/FileExplorerPane";
import { CodeEditorPane } from "./components/CodeEditorPane";
import { SettingsPane } from "./components/SettingsPane";
import { SearchPane } from "./components/SearchPane";
import { ViewerPane } from "./components/ViewerPane";
import { TerminalPane } from "./components/TerminalPane";
import { ControlBridge } from "./components/ControlBridge";
import { Welcome } from "./components/Welcome";

function WorkspaceShell() {
  const { registerTool } = useWorkspace();

  useEffect(() => {
    registerTool({
      type: "file-explorer",
      name: "Explorer",
      icon: "Folder",
      description: "Browse the filesystem",
      component: FileExplorerPane,
    });
    registerTool({
      type: "editor",
      name: "Editor",
      icon: "FileCode",
      description: "Read and edit files",
      component: CodeEditorPane,
    });
    registerTool({
      type: "viewer",
      name: "Viewer",
      icon: "Eye",
      description: "Rendered preview of PDFs, images, Markdown and more; follows the file on disk",
      component: ViewerPane,
    });
    registerTool({
      type: "terminal",
      name: "Terminal",
      icon: "Terminal",
      description: "A real shell on this machine",
      component: TerminalPane,
    });
    registerTool({
      type: "search",
      name: "Search",
      icon: "Search",
      description: "Find text in a folder with dSearch",
      component: SearchPane,
    });
    registerTool({
      type: "settings",
      name: "Settings",
      icon: "Sliders",
      description: "Workspace preferences",
      component: SettingsPane,
    });
  }, [registerTool]);

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--dss-bg-app)", color: "var(--dss-text)" }}
    >
      <ControlBridge />
      <Welcome />
      <main className="flex-1 min-h-0 relative">
        <LayoutManager />
      </main>
    </div>
  );
}

export default function App() {
  return (
    <WorkspaceProvider>
      <WorkspaceShell />
    </WorkspaceProvider>
  );
}
