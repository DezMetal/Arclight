//! Filesystem commands.
//!
//! These replace the Express `/api/files/*` endpoints. Moving them here removes
//! the HTTP surface entirely — the old server bound 0.0.0.0 with no auth and a
//! shell-exec route, which handed full RCE to anyone on the same network.
//! Tauri IPC is in-process, so there is no port and nothing to authenticate.
//!
//! Paths are handled Windows-first: absolute paths with drive letters, UNC
//! shares, and `\\?\` verbatim prefixes stripped on the way out so the UI never
//! shows them.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub modified: Option<u64>,
    pub readonly: bool,
    /// Set when metadata could not be read (locked file, broken link,
    /// permission denied). The entry is still listed rather than dropped.
    pub unreadable: bool,
}

#[derive(Serialize)]
pub struct DirListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<FileEntry>,
}

#[derive(Serialize)]
pub struct FileContent {
    pub path: String,
    pub content: String,
    pub truncated: bool,
    pub size: u64,
}

#[derive(Serialize)]
pub struct DriveInfo {
    pub path: String,
    pub label: String,
}

/// Largest file we will load into the editor. Beyond this the UI should offer
/// to open externally instead of hanging on a multi-gigabyte file.
const MAX_EDITABLE_BYTES: u64 = 16 * 1024 * 1024;

/// Strip Windows verbatim prefixes so paths shown to the user look normal.
fn display_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{stripped}");
    }
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    s
}

fn resolve(input: &str) -> Result<PathBuf, String> {
    if input.trim().is_empty() {
        return home_path().ok_or_else(|| "cannot determine home directory".to_string());
    }

    let expanded = if let Some(rest) = input.strip_prefix('~') {
        let home = home_path().ok_or_else(|| "cannot determine home directory".to_string())?;
        if rest.is_empty() {
            home
        } else {
            home.join(rest.trim_start_matches(['/', '\\']))
        }
    } else {
        PathBuf::from(input)
    };

    if !expanded.is_absolute() {
        return Err(format!("path must be absolute: {input}"));
    }

    Ok(expanded)
}

fn home_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn modified_secs(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
}

#[tauri::command]
pub fn fs_list(path: String) -> Result<DirListing, String> {
    let target = resolve(&path)?;

    let meta = std::fs::metadata(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;
    if !meta.is_dir() {
        return Err(format!("not a directory: {}", display_path(&target)));
    }

    let read_dir =
        std::fs::read_dir(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;

    let mut entries = Vec::new();
    for item in read_dir {
        let item = match item {
            Ok(i) => i,
            Err(_) => continue,
        };
        let entry_path = item.path();
        let name = item.file_name().to_string_lossy().to_string();

        // symlink_metadata does not follow links, so a broken link is still
        // described rather than erroring the whole listing.
        match std::fs::symlink_metadata(&entry_path) {
            Ok(md) => {
                let is_symlink = md.file_type().is_symlink();
                // For links, report the target's directory-ness when resolvable.
                let is_directory = if is_symlink {
                    std::fs::metadata(&entry_path)
                        .map(|m| m.is_dir())
                        .unwrap_or(false)
                } else {
                    md.is_dir()
                };
                entries.push(FileEntry {
                    name,
                    path: display_path(&entry_path),
                    is_directory,
                    is_symlink,
                    size: if md.is_dir() { 0 } else { md.len() },
                    modified: modified_secs(&md),
                    readonly: md.permissions().readonly(),
                    unreadable: false,
                });
            }
            Err(_) => entries.push(FileEntry {
                name,
                path: display_path(&entry_path),
                is_directory: false,
                is_symlink: false,
                size: 0,
                modified: None,
                readonly: true,
                unreadable: true,
            }),
        }
    }

    // Directories first, then case-insensitive by name — Explorer's ordering.
    entries.sort_by(|a, b| match (a.is_directory, b.is_directory) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(DirListing {
        path: display_path(&target),
        parent: target.parent().map(display_path),
        entries,
    })
}

#[tauri::command]
pub fn fs_read(path: String) -> Result<FileContent, String> {
    let target = resolve(&path)?;
    let meta = std::fs::metadata(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;

    if meta.is_dir() {
        return Err(format!("is a directory: {}", display_path(&target)));
    }

    let size = meta.len();
    if size > MAX_EDITABLE_BYTES {
        return Err(format!(
            "file is {:.1} MB, larger than the {} MB edit limit — open it externally instead",
            size as f64 / 1_048_576.0,
            MAX_EDITABLE_BYTES / 1_048_576
        ));
    }

    let bytes = std::fs::read(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;

    // Lossy decode keeps binary-ish files openable rather than failing outright.
    let content = String::from_utf8_lossy(&bytes).to_string();

    Ok(FileContent {
        path: display_path(&target),
        content,
        truncated: false,
        size,
    })
}

/// Largest file the viewer will load. Previews are read whole into the webview.
const MAX_VIEWABLE_BYTES: u64 = 128 * 1024 * 1024;

/// Raw bytes for the viewer (images, PDFs). Sent as a binary IPC response, not
/// JSON, so a multi-megabyte file is not inflated into a number array.
#[tauri::command]
pub fn fs_read_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let target = resolve(&path)?;
    let meta = std::fs::metadata(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;

    if meta.is_dir() {
        return Err(format!("is a directory: {}", display_path(&target)));
    }
    if meta.len() > MAX_VIEWABLE_BYTES {
        return Err(format!(
            "file is {:.1} MB, larger than the {} MB preview limit — open it with the system app instead",
            meta.len() as f64 / 1_048_576.0,
            MAX_VIEWABLE_BYTES / 1_048_576
        ));
    }

    let bytes = std::fs::read(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Serialize)]
pub struct FileStamp {
    pub size: u64,
    /// Milliseconds since the epoch. Millisecond resolution because a tool
    /// that rewrites a file twice in one second must still register twice.
    pub modified_ms: u64,
}

/// Cheap change fingerprint for a file. The viewer and the editor poll this to
/// notice on-disk changes; it reads metadata only, never the content.
#[tauri::command]
pub fn fs_stat(path: String) -> Result<FileStamp, String> {
    let target = resolve(&path)?;
    let meta = std::fs::metadata(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(FileStamp {
        size: meta.len(),
        modified_ms,
    })
}

#[tauri::command]
pub fn fs_write(path: String, content: String) -> Result<(), String> {
    let target = resolve(&path)?;
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", display_path(parent)))?;
        }
    }
    std::fs::write(&target, content).map_err(|e| format!("{}: {e}", display_path(&target)))
}

#[tauri::command]
pub fn fs_create(path: String, kind: String) -> Result<String, String> {
    let target = resolve(&path)?;

    if target.exists() {
        return Err(format!("already exists: {}", display_path(&target)));
    }

    match kind.as_str() {
        "dir" | "directory" | "folder" => {
            std::fs::create_dir_all(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?
        }
        _ => {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("{}: {e}", display_path(parent)))?;
            }
            std::fs::File::create(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;
        }
    }

    Ok(display_path(&target))
}

/// Delete a file or directory.
///
/// Deliberately not recursive-by-default: a directory delete must be opted into
/// explicitly so a mis-click cannot take a tree with it.
#[tauri::command]
pub fn fs_delete(path: String, recursive: bool) -> Result<(), String> {
    let target = resolve(&path)?;
    let meta = std::fs::symlink_metadata(&target)
        .map_err(|e| format!("{}: {e}", display_path(&target)))?;

    if meta.is_dir() {
        let non_empty = std::fs::read_dir(&target)
            .map(|mut d| d.next().is_some())
            .unwrap_or(false);
        if non_empty && !recursive {
            return Err(format!(
                "{} is not empty — pass recursive to delete its contents",
                display_path(&target)
            ));
        }
        if recursive {
            std::fs::remove_dir_all(&target)
                .map_err(|e| format!("{}: {e}", display_path(&target)))?;
        } else {
            std::fs::remove_dir(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;
        }
    } else {
        std::fs::remove_file(&target).map_err(|e| format!("{}: {e}", display_path(&target)))?;
    }

    Ok(())
}

fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    if src.is_dir() {
        std::fs::create_dir_all(dst)?;
        for entry in std::fs::read_dir(src)? {
            let entry = entry?;
            copy_tree(&entry.path(), &dst.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst).map(|_| ())
    }
}

/// Copy a file or a whole folder byte-for-byte. Refuses to overwrite, and to
/// copy a folder into itself.
#[tauri::command]
pub fn fs_copy(from: String, to: String) -> Result<String, String> {
    let src = resolve(&from)?;
    let dst = resolve(&to)?;
    if !src.exists() {
        return Err(format!("not found: {}", display_path(&src)));
    }
    if dst.exists() {
        return Err(format!("target already exists: {}", display_path(&dst)));
    }
    if src.is_dir() && dst.starts_with(&src) {
        return Err("cannot copy a folder into itself".to_string());
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", display_path(parent)))?;
    }
    copy_tree(&src, &dst).map_err(|e| format!("copy failed: {e}"))?;
    Ok(display_path(&dst))
}

#[tauri::command]
pub fn fs_rename(from: String, to: String) -> Result<String, String> {
    let src = resolve(&from)?;
    let dst = resolve(&to)?;

    if dst.exists() {
        return Err(format!("target already exists: {}", display_path(&dst)));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", display_path(parent)))?;
    }

    std::fs::rename(&src, &dst).map_err(|e| {
        format!(
            "rename {} -> {}: {e}",
            display_path(&src),
            display_path(&dst)
        )
    })?;

    Ok(display_path(&dst))
}

#[tauri::command]
pub fn fs_exists(path: String) -> bool {
    resolve(&path).map(|p| p.exists()).unwrap_or(false)
}

#[tauri::command]
pub fn fs_home_dir() -> Result<String, String> {
    home_path()
        .map(|p| display_path(&p))
        .ok_or_else(|| "cannot determine home directory".to_string())
}

/// Enumerate drive roots. On Windows this is what makes the explorer able to
/// leave the current volume at all; the old implementation was rooted at the
/// process cwd and could not reach another drive.
#[tauri::command]
pub fn fs_drives() -> Vec<DriveInfo> {
    #[cfg(windows)]
    {
        let mut out = Vec::new();
        for letter in b'A'..=b'Z' {
            let root = format!("{}:\\", letter as char);
            if Path::new(&root).exists() {
                out.push(DriveInfo {
                    path: root.clone(),
                    label: format!("{}:", letter as char),
                });
            }
        }
        out
    }
    #[cfg(not(windows))]
    {
        vec![DriveInfo {
            path: "/".to_string(),
            label: "/".to_string(),
        }]
    }
}

#[tauri::command]
pub fn open_external(path: String) -> Result<(), String> {
    let target = resolve(&path)?;
    if !target.exists() {
        return Err(format!("does not exist: {}", display_path(&target)));
    }
    opener_open(&target)
}

/// Show a path in the OS file manager with the item selected.
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = resolve(&path)?;
    if !target.exists() {
        return Err(format!("does not exist: {}", display_path(&target)));
    }

    #[cfg(windows)]
    {
        // /select, highlights the item inside its parent folder.
        std::process::Command::new("explorer.exe")
            .arg("/select,")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("explorer failed: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R"])
            .arg(&target)
            .spawn()
            .map_err(|e| format!("open failed: {e}"))?;
        return Ok(());
    }

    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let parent = target.parent().unwrap_or(&target);
        opener_open(parent)
    }
}

// --- dSearch ----------------------------------------------------------------
//
// The lab's file search tool (`tools/dSearch.py`, origin copy on PATH in the
// operator's scripts folder). It is run as a child process with `--json` and its
// output is turned into one structured result. Arguments go in as separate argv
// entries (never through a shell) and in `--flag=value` form, so a query that
// starts with `-` cannot be read as an option.

#[derive(serde::Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct DSearchRequest {
    /// Absolute directory (or `~`) to search.
    pub dir: String,
    pub query: Option<String>,
    /// `TYPE[:NAME]`, e.g. `def:register_*`. Overrides `query`.
    pub symbol: Option<String>,
    /// File wildcard, default `*.*`.
    pub file: Option<String>,
    pub recursive: bool,
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub invert: bool,
    pub hidden: bool,
    pub files_only: bool,
    pub context: Option<u32>,
    pub max_matches: Option<u32>,
    pub max_size: Option<String>,
    pub exclude: Vec<String>,
    pub exclude_dir: Vec<String>,
    /// Caller's id for this search, so `dsearch_cancel` can stop it.
    pub run_id: Option<String>,
    /// Stop after this many seconds (default 120; 0 = no limit).
    pub timeout_secs: Option<u64>,
}

/// A search that runs longer than this is stopped; the hits so far are kept.
const DSEARCH_DEFAULT_TIMEOUT_SECS: u64 = 120;

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DSearchResult {
    /// One object per hit, exactly as dSearch prints them with `--json`
    /// (`file`, `line`, `content`, and `end_line` / `is_match` when present).
    pub matches: Vec<serde_json::Value>,
    /// Plain file names (files-only mode, or no query at all).
    pub files: Vec<String>,
    /// `[WARN]` lines dSearch printed, e.g. a file it could not read.
    pub warnings: Vec<String>,
    /// Set when output was cut at `DSEARCH_MAX_LINES`; nothing is dropped silently.
    pub truncated: bool,
    /// Why the search ended early: `cancelled`, `timeout` or `cap`. None = ran to the end.
    pub stopped: Option<String>,
    /// Wall time of the search.
    pub elapsed_ms: u64,
}

/// Most output lines handed back to the UI in one call.
const DSEARCH_MAX_LINES: usize = 5000;

fn dsearch_args(req: &DSearchRequest) -> Vec<String> {
    let mut a: Vec<String> = vec!["--dir=.".into(), "--json".into(), "--threads=4".into()];
    // `-d .` alone is non-recursive; the script only recurses when asked.
    if req.recursive || req.symbol.is_some() {
        a.push("--recursive".into());
    }
    if let Some(s) = req.symbol.as_ref().filter(|s| !s.trim().is_empty()) {
        a.push(format!("--symbol={s}"));
    } else if let Some(q) = req.query.as_ref().filter(|q| !q.is_empty()) {
        a.push(format!("--query={q}"));
    }
    if let Some(f) = req.file.as_ref().filter(|f| !f.trim().is_empty()) {
        a.push(format!("--file={f}"));
    }
    if req.regex {
        a.push("--regex".into());
    }
    if req.case_sensitive {
        a.push("--case-sensitive".into());
    }
    if req.whole_word {
        a.push("--word-regexp".into());
    }
    if req.invert {
        a.push("--invert-match".into());
    }
    if req.hidden {
        a.push("--hidden".into());
    }
    if req.files_only {
        a.push("--files-with-matches".into());
    }
    if let Some(c) = req.context {
        a.push(format!("--context={c}"));
    }
    if let Some(m) = req.max_matches {
        a.push(format!("--max-matches={m}"));
    }
    if let Some(s) = req.max_size.as_ref().filter(|s| !s.trim().is_empty()) {
        a.push(format!("--max-size={s}"));
    }
    for e in &req.exclude {
        a.push(format!("--exclude={e}"));
    }
    for e in &req.exclude_dir {
        a.push(format!("--exclude-dir={e}"));
    }
    a
}

fn dsearch_parse(stdout: &str) -> DSearchResult {
    let mut out = DSearchResult::default();
    let mut seen = 0usize;
    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }
        seen += 1;
        if seen > DSEARCH_MAX_LINES {
            out.truncated = true;
            break;
        }
        if line.starts_with("[WARN]") {
            out.warnings.push(line.to_string());
        } else if line.starts_with('{') {
            match serde_json::from_str::<serde_json::Value>(line) {
                Ok(v) => out.matches.push(v),
                Err(_) => out.warnings.push(format!("unparsed output: {line}")),
            }
        } else {
            out.files.push(line.to_string());
        }
    }
    out
}

/// Where `dSearch.py` lives: bundled resource first, then the source tree (dev).
fn dsearch_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let mut tried = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        tried.push(res.join("tools").join("dSearch.py"));
    }
    tried.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("tools").join("dSearch.py"));
    for p in &tried {
        if p.is_file() {
            return Ok(p.clone());
        }
    }
    Err(format!(
        "dSearch.py not found; looked in: {}",
        tried.iter().map(|p| display_path(p)).collect::<Vec<_>>().join(", ")
    ))
}

fn dsearch_run(script: &Path, req: &DSearchRequest) -> Result<DSearchResult, String> {
    let dir = resolve(&req.dir)?;
    if !dir.is_dir() {
        return Err(format!("not a directory: {}", display_path(&dir)));
    }
    let cancel = dsearch_register(req.run_id.as_deref());
    let out = dsearch_supervise(script, req, &dir, &cancel);
    dsearch_unregister(req.run_id.as_deref());
    out
}

/// Searches in flight, by the caller's run id, so `dsearch_cancel` can stop one.
fn dsearch_runs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn dsearch_register(run_id: Option<&str>) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Some(id) = run_id.filter(|s| !s.is_empty()) {
        if let Ok(mut m) = dsearch_runs().lock() {
            // A new search with the same id replaces (and stops) the old one.
            if let Some(old) = m.insert(id.to_string(), flag.clone()) {
                old.store(true, Ordering::SeqCst);
            }
        }
    }
    flag
}

fn dsearch_unregister(run_id: Option<&str>) {
    if let Some(id) = run_id.filter(|s| !s.is_empty()) {
        if let Ok(mut m) = dsearch_runs().lock() {
            m.remove(id);
        }
    }
}

/// Start dSearch and watch it. It is stopped (and the hits so far are kept and
/// labelled) when the caller cancels, when the time limit passes, or when the
/// output reaches `DSEARCH_MAX_LINES` -- so a broad search ends in seconds with
/// an honest "cut" note instead of running the whole tree to the end.
fn dsearch_supervise(
    script: &Path,
    req: &DSearchRequest,
    dir: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<DSearchResult, String> {
    // `python3` is the house interpreter; `py -3` is the Windows launcher fallback.
    let candidates: [(&str, &[&str]); 2] = [("python3", &[]), ("py", &["-3"])];
    let mut last_err = String::new();
    for (exe, pre) in candidates {
        let mut cmd = std::process::Command::new(exe);
        cmd.args(pre)
            .arg("-I")
            .arg(script)
            .args(dsearch_args(req))
            .current_dir(dir)
            .env("PYTHONIOENCODING", "utf-8")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                last_err = format!("{exe}: {e}");
                continue;
            }
        };

        let lines: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let capped = Arc::new(AtomicBool::new(false));
        let err_text: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));

        let out_pipe = child.stdout.take();
        let out_thread = {
            let (lines, capped) = (lines.clone(), capped.clone());
            std::thread::spawn(move || {
                let Some(pipe) = out_pipe else { return };
                let mut r = std::io::BufReader::new(pipe);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match r.read_until(b'\n', &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                    let s = String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_string();
                    if s.trim().is_empty() {
                        continue;
                    }
                    let mut v = lines.lock().unwrap();
                    if v.len() >= DSEARCH_MAX_LINES {
                        capped.store(true, Ordering::SeqCst);
                        break;
                    }
                    v.push(s);
                }
            })
        };
        let err_pipe = child.stderr.take();
        let err_thread = {
            let err_text = err_text.clone();
            std::thread::spawn(move || {
                let Some(pipe) = err_pipe else { return };
                let mut bytes = Vec::new();
                let _ = pipe.take(64 * 1024).read_to_end(&mut bytes);
                *err_text.lock().unwrap() = String::from_utf8_lossy(&bytes).to_string();
            })
        };

        let started = Instant::now();
        let limit = req.timeout_secs.unwrap_or(DSEARCH_DEFAULT_TIMEOUT_SECS);
        let mut stopped: Option<&'static str> = None;
        let status = loop {
            match child.try_wait() {
                Ok(Some(s)) => break Some(s),
                Ok(None) => {}
                Err(e) => return Err(format!("dSearch wait failed: {e}")),
            }
            if cancel.load(Ordering::SeqCst) {
                stopped = Some("cancelled");
            } else if capped.load(Ordering::SeqCst) {
                stopped = Some("cap");
            } else if limit > 0 && started.elapsed() >= Duration::from_secs(limit) {
                stopped = Some("timeout");
            }
            if stopped.is_some() {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            std::thread::sleep(Duration::from_millis(15));
        };

        // After a clean exit the pipes are closed, so joining is safe. After a
        // kill a launcher's grandchild may still hold them: take what is there.
        if status.is_some() {
            let _ = out_thread.join();
            let _ = err_thread.join();
        }
        let stderr = err_text.lock().unwrap().trim().to_string();

        if let Some(s) = status {
            if !s.success() && !capped.load(Ordering::SeqCst) {
                return Err(format!(
                    "dSearch failed ({}): {}",
                    s,
                    if stderr.is_empty() { "no error text" } else { &stderr }
                ));
            }
        }
        let text = lines.lock().unwrap().join("\n");
        let mut res = dsearch_parse(&text);
        // dSearch reports bad directories / patterns on stderr with exit 0.
        for l in stderr.lines().filter(|l| !l.trim().is_empty()) {
            res.warnings.push(l.to_string());
        }
        if capped.load(Ordering::SeqCst) {
            res.truncated = true;
            stopped = stopped.or(Some("cap"));
        }
        res.stopped = stopped.map(|s| s.to_string());
        res.elapsed_ms = started.elapsed().as_millis() as u64;
        return Ok(res);
    }
    Err(format!("could not start Python for dSearch ({last_err})"))
}

/// Run dSearch and return structured results. Async so a long search does not
/// block the IPC thread.
#[tauri::command]
pub async fn dsearch(app: tauri::AppHandle, request: DSearchRequest) -> Result<DSearchResult, String> {
    let script = dsearch_script(&app)?;
    tauri::async_runtime::spawn_blocking(move || dsearch_run(&script, &request))
        .await
        .map_err(|e| format!("dSearch task failed: {e}"))?
}

/// Stop a running search by the `runId` it was started with. Returns whether
/// one was found. The hits found so far still come back, marked `cancelled`.
#[tauri::command]
pub fn dsearch_cancel(run_id: String) -> bool {
    match dsearch_runs().lock() {
        Ok(m) => match m.get(&run_id) {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        },
        Err(_) => false,
    }
}

fn opener_open(target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        // Going through cmd's `start` avoids quoting pitfalls with paths that
        // contain spaces or ampersands. The empty "" is start's title argument.
        std::process::Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(target)
            .spawn()
            .map_err(|e| format!("start failed: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("open failed: {e}"))?;
        Ok(())
    }

    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_verbatim_prefix() {
        assert_eq!(display_path(Path::new(r"\\?\C:\Users\dev")), r"C:\Users\dev");
    }

    #[test]
    fn strips_verbatim_unc_prefix() {
        assert_eq!(
            display_path(Path::new(r"\\?\UNC\server\share")),
            r"\\server\share"
        );
    }

    #[test]
    fn rejects_relative_paths() {
        assert!(resolve("some/relative/path").is_err());
    }

    #[test]
    fn expands_bare_tilde_to_home() {
        let got = resolve("~").unwrap();
        assert_eq!(Some(got), home_path());
    }

    fn script() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tools")
            .join("dSearch.py")
    }

    #[test]
    fn dsearch_args_cannot_be_read_as_flags() {
        let req = DSearchRequest {
            dir: "C:\\x".into(),
            query: Some("--regex".into()),
            ..Default::default()
        };
        let a = dsearch_args(&req);
        assert!(a.contains(&"--query=--regex".to_string()));
        assert!(!a.contains(&"--regex".to_string()));
    }

    #[test]
    fn dsearch_parse_splits_matches_files_and_warnings() {
        let r = dsearch_parse(
            "{\"file\": \"a.txt\", \"line\": 2, \"content\": \"hi\"}\nb.txt\n[WARN] Could not read file c.txt: boom\n",
        );
        assert_eq!(r.matches.len(), 1);
        assert_eq!(r.matches[0]["line"], 2);
        assert_eq!(r.files, vec!["b.txt"]);
        assert_eq!(r.warnings.len(), 1);
        assert!(!r.truncated);
    }

    /// Runs the real dSearch.py against a real temp tree. Fails (does not skip)
    /// if Python cannot be started, so a broken setup is never reported as green.
    #[test]
    fn dsearch_finds_a_line_through_the_real_script() {
        let dir = std::env::temp_dir().join(format!("arclight_dsearch_{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), "one\nneedle here\nthree\n").unwrap();
        std::fs::write(dir.join("sub").join("b.txt"), "nothing\n").unwrap();

        let req = DSearchRequest {
            dir: dir.to_string_lossy().to_string(),
            query: Some("needle".into()),
            recursive: true,
            ..Default::default()
        };
        let got = dsearch_run(&script(), &req);
        let _ = std::fs::remove_dir_all(&dir);
        let got = got.unwrap();
        assert_eq!(got.matches.len(), 1, "{got:?}");
        assert_eq!(got.matches[0]["file"], "a.txt");
        assert_eq!(got.matches[0]["line"], 2);
        assert_eq!(got.matches[0]["content"], "needle here");
    }

    /// The walker must not enter hidden or excluded folders (the cause of the
    /// slow searches: it used to walk node_modules / .git and filter afterwards).
    #[test]
    fn dsearch_does_not_enter_hidden_or_excluded_dirs() {
        let dir = std::env::temp_dir().join(format!("arclight_dsearch_prune_{}", std::process::id()));
        for d in ["src", "node_modules/pkg", ".git"] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        std::fs::write(dir.join("src").join("a.txt"), "needle\n").unwrap();
        std::fs::write(dir.join("node_modules/pkg/b.txt"), "needle\n").unwrap();
        std::fs::write(dir.join(".git").join("c.txt"), "needle\n").unwrap();

        let mut req = DSearchRequest {
            dir: dir.to_string_lossy().to_string(),
            query: Some("needle".into()),
            recursive: true,
            exclude_dir: vec!["node_modules".into()],
            ..Default::default()
        };
        let skipped = dsearch_run(&script(), &req);
        req.hidden = true;
        req.exclude_dir.clear();
        let all = dsearch_run(&script(), &req);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(skipped.unwrap().matches.len(), 1);
        assert_eq!(all.unwrap().matches.len(), 3);
    }

    /// Output past the cap ends the search early and says so.
    #[test]
    fn dsearch_cap_stops_and_labels() {
        let dir = std::env::temp_dir().join(format!("arclight_dsearch_cap_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let body: String = (0..(DSEARCH_MAX_LINES + 50)).map(|i| format!("needle {i}\n")).collect();
        std::fs::write(dir.join("big.txt"), body).unwrap();
        let req = DSearchRequest {
            dir: dir.to_string_lossy().to_string(),
            query: Some("needle".into()),
            recursive: true,
            ..Default::default()
        };
        let got = dsearch_run(&script(), &req);
        let _ = std::fs::remove_dir_all(&dir);
        let got = got.unwrap();
        assert!(got.truncated, "{:?}", got.stopped);
        assert_eq!(got.stopped.as_deref(), Some("cap"));
        assert_eq!(got.matches.len(), DSEARCH_MAX_LINES);
    }

    /// Binary bytes survive, folders copy whole, and nothing is overwritten.
    #[test]
    fn fs_copy_is_byte_exact_recursive_and_refuses_overwrite() {
        let root = std::env::temp_dir().join(format!("arclight_copy_{}", std::process::id()));
        std::fs::create_dir_all(root.join("src/inner")).unwrap();
        let bytes: Vec<u8> = vec![0, 159, 146, 150, 255, 0, 1];
        std::fs::write(root.join("src/inner/blob.bin"), &bytes).unwrap();

        let dst = root.join("dst");
        let copied = fs_copy(root.join("src").to_string_lossy().into(), dst.to_string_lossy().into());
        let again = fs_copy(root.join("src").to_string_lossy().into(), dst.to_string_lossy().into());
        let into_self = fs_copy(
            root.join("src").to_string_lossy().into(),
            root.join("src/inner/x").to_string_lossy().into(),
        );
        let got = std::fs::read(dst.join("inner/blob.bin"));
        let _ = std::fs::remove_dir_all(&root);

        assert!(copied.is_ok(), "{copied:?}");
        assert_eq!(got.unwrap(), bytes);
        assert!(again.is_err(), "second copy must not overwrite");
        assert!(into_self.is_err(), "folder into itself must be refused");
    }

    #[test]
    fn dsearch_rejects_missing_directory() {
        let req = DSearchRequest {
            dir: "C:\\definitely\\not\\here".into(),
            query: Some("x".into()),
            ..Default::default()
        };
        assert!(dsearch_run(&script(), &req).is_err());
    }

    #[test]
    fn expands_tilde_with_subpath() {
        let got = resolve("~/projects").unwrap();
        let want = home_path().unwrap().join("projects");
        assert_eq!(got, want);
    }
}
