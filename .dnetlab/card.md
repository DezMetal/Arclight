---
kind: project
name: Arclight
stage: active
status: Viewer frame, context-menu fix and the editor's external-change guard approved and compiled (tsc, cargo check, cargo test). dSearch is not done yet.
next: "DSEARCH IN ARCLIGHT -- left from the operator's note of 2026-11-24 (the first of its four asks, never done): implement `dSearch`, the lab's file search tool, in Arclight. Copies of the code are in Arclight/tools (dSearch.py, dSearch.bat); the real versions are on PATH in C:\Users\user\scripts. Never rebuild the exe unless the mission says so."
waiting_on: Needs an audit for found bugs and necessary tweaks awaiting the feedback on the notes section of this, which will suggest next features and plans. Should provide a report. No code changes are needed at this time, just reporting.
launch:
  - "types: npx tsc --noEmit"
  - "rust: cargo check --manifest-path src-tauri/Cargo.toml --target-dir %USERPROFILE%\.dnetlab\cache\arclight-target"
  - "rusttests: cargo test --manifest-path src-tauri/Cargo.toml --target-dir %USERPROFILE%\.dnetlab\cache\arclight-target"
keeper: steward
keeper_goal: never rebuild the exe unless included in mission brief.
updated: 2026-11-25
done:
  - "2026-11-25 · NOT DONE YET; REVISIT NOW: - would like to implement `dSearch` -- our file search tool. We have included COPIES of the code in 'C:\Users\user\Documents\pythons\test\Arclight\tools'; the REAL versions on this machine are accessible from anywhere, as they are on PATH inside 'C:\Users\user\scripts' (dSearch.py; dSearch.bat). - Right now it is very difficult or sometimes impossible to see or reach the entire right-click context menu. If the screen or the option is like near the bottom of the screen so we need the context menu to move so that it's always accessible regardless of the frame size. - There are other things that we still sometimes have to open file explorer. It's very close to being a total replacement, but like file explorer still lets us see previews of things. We don't need the previews thing because of how our frames work, but what I'm saying is certain file types like PDFs, ,MD, images, other rendered things, etc. we would like to be able to see those. Maybe we should add a viewer frame in addition to the current types that we have like Editor, Explorer, Terminal, .. Viewer. (we *can* see things like .md.. but we have no easy way of seeing the rendered view.) - Lastly, for now, there's one dangerous piece that I have noticed and I haven't had any issue because I've noticed it, but the preservation of the files, if I have an explorer or an editor open, sometimes external changes or, God forbid, I open another frame in the same file, we very quickly end up with a mess of, like, if we don't meticulously hit save, then we can lose things on accident that way, especially with the AI doing or any kind of integration with the API at the same time. So like this goes in hand with that previous note, adding the viewer frame. If we're editing something and we have something open in the viewer, we should like instantaneously see the like on-disc changed results. - Other than this, it's just minor quality of life things, consistencies and whatnot, basic. Everything, the points above are the main things. · run 20261124-152737-752226 · context menu kept on screen, Viewer frame (PDF, images, Markdown, HTML, audio, video), editor guard against external changes · checks: tsc passed, cargo check passed, cargo test 15 passed (run by claude after approval) · left: part 1, dSearch, not done (the run's report never named it)"
---

Notes for people. Anything here is yours; the Dash shows it and never rewrites it.
