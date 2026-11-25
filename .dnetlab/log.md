# Log

Newest last. Anyone may append: the operator, the Dash, an agent.

## 2026-11-20 13:40 · operator

Registered as a project.

## 2026-11-20 13:43 · operator

stage: — → active
status: — → Current version is stable, open source on GitHub and used daily for work.
waiting_on: — → Needs an audit for found bugs and necessary tweaks awaiting the feedback on the notes section of this, which will suggest next features and plans. Should provide a report. No code changes are needed at this time, just reporting.

## 2026-11-20 13:52 · operator

- would like to implement `dSearch` -- our file search tool. We have included COPIES of the code in "C:\Users\user\Documents\pythons\test\Arclight\tools";  the REAL versions on this machine are accessible from anywhere, as they are on PATH inside "C:\Users\user\scripts" (dSearch.py; dSearch.bat).

- Right now it is very difficult or sometimes impossible to see or reach the entire right-click context menu. If the screen or the option is like near the bottom of the screen so we need the context menu to move so that it's always accessible regardless of the frame size.

- There are other things that we still sometimes have to open file explorer. It's very close to being a total replacement, but like file explorer still lets us see previews of things. We don't need the previews thing because of how our frames work, but what I'm saying is certain file types like PDFs, ,MD,  images, other rendered things, etc. we would like to be able to see those. Maybe we should add a viewer frame in addition to the current types that we have like Editor, Explorer, Terminal, .. Viewer.   (we *can* see things like .md.. but we have no easy way of seeing the rendered view.)

- Lastly, for now, there's one dangerous piece that I have noticed and I haven't had any issue because I've noticed it, but the preservation of the files, if I have an explorer or an editor open, sometimes external changes or, God forbid, I open another frame in the same file, we very quickly end up with a mess of, like, if we don't meticulously hit save, then we can lose things on accident that way, especially with the AI doing or any kind of integration with the API at the same time. So like this goes in hand with that previous note, adding the viewer frame. If we're editing something and we have something open in the viewer, we should like instantaneously see the like on-disc changed results.

- Other than this, it's just minor quality of life things, consistencies and whatnot, basic. Everything, the points above are the main things.

## 2026-11-24 15:26 · operator

NOT DONE YET; REVISIT NOW:
- would like to implement `dSearch` -- our file search tool. We have included COPIES of the code in "C:\Users\user\Documents\pythons\test\Arclight\tools"; the REAL versions on this machine are accessible from anywhere, as they are on PATH inside "C:\Users\user\scripts" (dSearch.py; dSearch.bat).
- Right now it is very difficult or sometimes impossible to see or reach the entire right-click context menu. If the screen or the option is like near the bottom of the screen so we need the context menu to move so that it's always accessible regardless of the frame size.
- There are other things that we still sometimes have to open file explorer. It's very close to being a total replacement, but like file explorer still lets us see previews of things. We don't need the previews thing because of how our frames work, but what I'm saying is certain file types like PDFs, ,MD, images, other rendered things, etc. we would like to be able to see those. Maybe we should add a viewer frame in addition to the current types that we have like Editor, Explorer, Terminal, .. Viewer. (we *can* see things like .md.. but we have no easy way of seeing the rendered view.)
- Lastly, for now, there's one dangerous piece that I have noticed and I haven't had any issue because I've noticed it, but the preservation of the files, if I have an explorer or an editor open, sometimes external changes or, God forbid, I open another frame in the same file, we very quickly end up with a mess of, like, if we don't meticulously hit save, then we can lose things on accident that way, especially with the AI doing or any kind of integration with the API at the same time. So like this goes in hand with that previous note, adding the viewer frame. If we're editing something and we have something open in the viewer, we should like instantaneously see the like on-disc changed results.
- Other than this, it's just minor quality of life things, consistencies and whatnot, basic. Everything, the points above are the main things.

## 2026-11-24 15:33 · Dash · keeper

steward did not start: an object with agent, part and optionally after and deny

## 2026-11-25 10:12 · jobs

Done (approved in the Workspace by claude (operator's go-ahead, 2026-11-25)): NOT DONE YET; REVISIT NOW: - would like to implement `dSearch` -- our file search tool. We have included COPIES of the code in "C:\Users\user\Documents\pythons\

## 2026-11-25 10:16 · claude (operator's go-ahead 2026-11-25)

Declared launch `types`: `npx tsc --noEmit`

## 2026-11-25 10:16 · claude (operator's go-ahead 2026-11-25)

Declared launch `rust`: `cargo check --manifest-path src-tauri/Cargo.toml --target-dir %USERPROFILE%\.dnetlab\cache\arclight-target`

## 2026-11-25 10:16 · claude (operator's go-ahead 2026-11-25)

Declared launch `rusttests`: `cargo test --manifest-path src-tauri/Cargo.toml --target-dir %USERPROFILE%\.dnetlab\cache\arclight-target`

## 2026-11-25 10:16 · claude (operator's go-ahead 2026-11-25)

next, added: DSEARCH IN ARCLIGHT -- left from the operator's note of 2026-11-24 (the first of its four asks, never done): implement `dSearch`, the lab's file search tool, in Arclight. Copies of the code are in Arclight/tools (dSearch.py, dSearch.bat); the real versions are on PATH in C:\Users\user\scripts. Never rebuild the exe unless the mission says so.
status: Current version is stable, open source on GitHub and used daily for work. → Viewer frame, context-menu fix and the editor's external-change guard approved and compiled (tsc, cargo check, cargo test). dSearch is not done yet.
Repaired: approving run 20261124-152737 filed the operator's whole four-part note as done, though part 1 (dSearch) was never done and the done line cut the note at 200 characters. Done line restored in full with what was and was not done; dSearch is back on next. Gates declared: types, rust, rusttests.

## 2026-11-25 10:25 · steward

Staged: 4 files (fs_api.rs, lib.rs, tauri.conf.json, api.ts) to integrate dSearch.
Still to do: run `cargo test` in `src-tauri` and fix any compiler errors, add the UI search pane/box, and confirm the bundled script execution.
Scout and worker agree on the scope; worker has handled the Tauri wrapper and frontend API integration.
dash.log Arclight: integration work staged; awaiting compiler verification and UI implementation.
dash.update_card Arclight: waiting_on remains "dev"; next: manual test and UI component development.
