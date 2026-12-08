use chrono::{DateTime, Local, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager, RunEvent, State};
#[cfg(target_os = "macos")]
use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
use walkdir::{DirEntry, WalkDir};

const APP_CONFIG_FILE: &str = "vault-desktop-config.json";
static BACKUP_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupConfig {
    enabled: bool,
    folder: Option<String>,
    interval_hours: u64,
    last_backup: Option<String>,
}

impl Default for BackupConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            folder: None,
            interval_hours: 24,
            last_backup: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DesktopConfig {
    vault_path: Option<String>,
    onboarded: bool,
    backup: BackupConfig,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EngineInfo {
    running: bool,
    ready: bool,
    port: Option<u16>,
    base_url: Option<String>,
    vault_path: Option<String>,
    launcher: Option<String>,
    last_error: Option<String>,
    logs: Vec<String>,
}

impl Default for EngineInfo {
    fn default() -> Self {
        Self {
            running: false,
            ready: false,
            port: None,
            base_url: None,
            vault_path: None,
            launcher: None,
            last_error: None,
            logs: Vec::new(),
        }
    }
}

struct EngineState {
    child: Option<Child>,
    port: Option<u16>,
    vault_path: Option<String>,
    launcher: Option<String>,
    last_error: Option<String>,
    logs: Arc<Mutex<VecDeque<String>>>,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            child: None,
            port: None,
            vault_path: None,
            launcher: None,
            last_error: None,
            logs: Arc::new(Mutex::new(VecDeque::new())),
        }
    }
}

#[derive(Default)]
struct AppState {
    engine: Mutex<EngineState>,
    config_path: Mutex<Option<PathBuf>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopState {
    config: DesktopConfig,
    engine: EngineInfo,
    external_volumes: Vec<String>,
    tauri: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportOperation {
    source: String,
    target: String,
    kind: String,
    action: String,
    bytes: u64,
    sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportPlan {
    source: String,
    target_vault: String,
    target_root: String,
    import_root_name: String,
    notes: usize,
    attachments: usize,
    total_bytes: u64,
    wikilinks: usize,
    tags: usize,
    frontmatter_notes: usize,
    creates: usize,
    updates: usize,
    skips: usize,
    dry_run: bool,
    operations: Vec<ImportOperation>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupResult {
    snapshot_path: String,
    files: usize,
    bytes: u64,
    started_at: String,
    finished_at: String,
    duration_ms: u128,
}

fn push_log(logs: &Arc<Mutex<VecDeque<String>>>, line: String) {
    if line.trim().is_empty() {
        return;
    }
    if let Ok(mut q) = logs.lock() {
        q.push_back(line);
        while q.len() > 120 {
            q.pop_front();
        }
    }
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("app config dir unavailable: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create config dir: {e}"))?;
    Ok(dir.join(APP_CONFIG_FILE))
}

fn read_config(path: &Path) -> DesktopConfig {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<DesktopConfig>(&s).ok())
        .unwrap_or_default()
}

fn write_config(path: &Path, cfg: &DesktopConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("cannot create config dir: {e}"))?;
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(path, body).map_err(|e| format!("cannot write config: {e}"))
}

fn state_config_path(app: &AppHandle, state: &State<'_, AppState>) -> Result<PathBuf, String> {
    if let Some(p) = state.config_path.lock().map_err(|e| e.to_string())?.clone() {
        return Ok(p);
    }
    let p = config_path(app)?;
    *state.config_path.lock().map_err(|e| e.to_string())? = Some(p.clone());
    Ok(p)
}

fn engine_snapshot(engine: &mut EngineState) -> EngineInfo {
    let mut running = false;
    let mut exited_error = None;
    if let Some(child) = engine.child.as_mut() {
        match child.try_wait() {
            Ok(None) => running = true,
            Ok(Some(status)) => {
                exited_error = Some(format!("engine exited with {status}"));
                engine.child = None;
            }
            Err(e) => {
                exited_error = Some(format!("engine status error: {e}"));
                engine.child = None;
            }
        }
    }
    if let Some(e) = exited_error {
        engine.last_error = Some(e);
    }
    let port = engine.port;
    let ready = running
        && port
            .map(|p| std::net::TcpStream::connect(("127.0.0.1", p)).is_ok())
            .unwrap_or(false);
    EngineInfo {
        running,
        ready,
        port,
        base_url: port.map(|p| format!("http://127.0.0.1:{p}")),
        vault_path: engine.vault_path.clone(),
        launcher: engine.launcher.clone(),
        last_error: engine.last_error.clone(),
        logs: engine
            .logs
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default(),
    }
}

fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| e.to_string())
}

fn script_command(node: &Path, script: &Path) -> Command {
    let mut c = Command::new(node);
    c.arg(script);
    c
}

fn engine_launcher(app: &AppHandle) -> Result<(Command, String), String> {
    if let Ok(raw) = std::env::var("VAULT_ENGINE_CMD") {
        let mut parts = raw.split_whitespace();
        if let Some(bin) = parts.next() {
            let mut c = Command::new(bin);
            c.args(parts);
            return Ok((c, format!("env VAULT_ENGINE_CMD={bin}")));
        }
    }
    if let Ok(bin) = std::env::var("VAULT_ENGINE_BIN") {
        let path = PathBuf::from(&bin);
        if path.extension().and_then(|s| s.to_str()) == Some("js") {
            let node = std::env::var("VAULT_NODE_BIN").unwrap_or_else(|_| "node".into());
            let mut c = Command::new(node);
            c.arg(path);
            return Ok((c, format!("env VAULT_ENGINE_BIN={bin}")));
        }
        return Ok((Command::new(path), format!("env VAULT_ENGINE_BIN={bin}")));
    }

    if let Ok(resources) = app.path().resource_dir() {
        let cli = resources.join("sidecar/engine/dist/cli.js");
        if cli.exists() {
            let bundled_node = resources.join("sidecar/engine/node");
            let node = if bundled_node.exists() {
                bundled_node
            } else {
                PathBuf::from(std::env::var("VAULT_NODE_BIN").unwrap_or_else(|_| "node".into()))
            };
            return Ok((script_command(&node, &cli), format!("bundled engine {}", cli.display())));
        }
    }

    let dev_cli = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("dist/cli.js"));
    if let Some(cli) = dev_cli {
        if cli.exists() {
            let node = PathBuf::from(std::env::var("VAULT_NODE_BIN").unwrap_or_else(|_| "node".into()));
            return Ok((script_command(&node, &cli), format!("dev engine {}", cli.display())));
        }
    }

    if which_exists("engram") {
        return Ok((Command::new("engram"), "system engram".into()));
    }
    Err("no VAULT engine found; build the repo with `npm run build`, install `engram`, or set VAULT_ENGINE_BIN".into())
}

fn which_exists(name: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|p| p.join(name).exists()))
        .unwrap_or(false)
}

fn prepare_engine_command(app: &AppHandle, vault: &str, port: u16, init_only: bool) -> Result<(Command, String), String> {
    let (mut c, label) = engine_launcher(app)?;
    c.arg("-v").arg(vault);
    if init_only {
        c.arg("init");
    } else {
        c.arg("serve").arg("--port").arg(port.to_string());
    }
    c.env("VAULT_DESKTOP", "1");
    if label.starts_with("bundled engine") && std::env::var_os("ENGRAM_EMBED_BACKEND").is_none() {
        c.env("ENGRAM_EMBED_BACKEND", "none");
    }
    Ok((c, label))
}

fn stop_child(engine: &mut EngineState) {
    if let Some(mut child) = engine.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    engine.port = None;
    engine.vault_path = None;
    engine.launcher = None;
}

#[tauri::command]
fn engine_status(state: State<'_, AppState>) -> EngineInfo {
    let mut engine = state.engine.lock().expect("engine mutex poisoned");
    engine_snapshot(&mut engine)
}

#[tauri::command]
fn stop_engine(state: State<'_, AppState>) -> EngineInfo {
    let mut engine = state.engine.lock().expect("engine mutex poisoned");
    stop_child(&mut engine);
    engine_snapshot(&mut engine)
}

#[tauri::command]
fn start_engine(app: AppHandle, state: State<'_, AppState>, vault_path: String) -> Result<EngineInfo, String> {
    let vault = PathBuf::from(&vault_path);
    if !vault.exists() {
        return Err(format!("vault folder does not exist: {vault_path}"));
    }
    if !vault.is_dir() {
        return Err(format!("vault path is not a folder: {vault_path}"));
    }

    let mut engine = state.engine.lock().map_err(|e| e.to_string())?;
    if engine.child.is_some() && engine.vault_path.as_deref() == Some(vault_path.as_str()) {
        return Ok(engine_snapshot(&mut engine));
    }
    stop_child(&mut engine);

    let port = free_port()?;
    let (mut init_cmd, label) = prepare_engine_command(&app, &vault_path, port, true)?;
    let init_out = init_cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("failed to initialize engine vault with {label}: {e}"))?;
    if !init_out.status.success() {
        return Err(format!(
            "engine init failed: {}",
            String::from_utf8_lossy(&init_out.stderr).trim()
        ));
    }

    let (mut cmd, label) = prepare_engine_command(&app, &vault_path, port, false)?;
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to start {label}: {e}"))?;

    if let Some(stdout) = child.stdout.take() {
        let logs = engine.logs.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                push_log(&logs, line);
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let logs = engine.logs.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                push_log(&logs, line);
            }
        });
    }

    engine.child = Some(child);
    engine.port = Some(port);
    engine.vault_path = Some(vault_path);
    engine.launcher = Some(label);
    engine.last_error = None;
    Ok(engine_snapshot(&mut engine))
}

fn external_volumes() -> Vec<String> {
    let root = Path::new("/Volumes");
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(root) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == "Macintosh HD" {
                continue;
            }
            if e.path().is_dir() {
                out.push(e.path().display().to_string());
            }
        }
    }
    out.sort();
    out
}

#[tauri::command]
fn desktop_state(app: AppHandle, state: State<'_, AppState>) -> Result<DesktopState, String> {
    let path = state_config_path(&app, &state)?;
    let cfg = read_config(&path);
    let mut engine = state.engine.lock().map_err(|e| e.to_string())?;
    Ok(DesktopState {
        config: cfg,
        engine: engine_snapshot(&mut engine),
        external_volumes: external_volumes(),
        tauri: true,
    })
}

#[tauri::command]
fn set_vault_path(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<DesktopConfig, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        fs::create_dir_all(&p).map_err(|e| format!("cannot create vault folder: {e}"))?;
    }
    if !p.is_dir() {
        return Err("vault path is not a folder".into());
    }
    let cfg_path = state_config_path(&app, &state)?;
    let mut cfg = read_config(&cfg_path);
    cfg.vault_path = Some(path);
    cfg.onboarded = true;
    write_config(&cfg_path, &cfg)?;
    Ok(cfg)
}

#[tauri::command]
fn set_backup_config(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    folder: Option<String>,
    interval_hours: Option<u64>,
) -> Result<DesktopConfig, String> {
    if let Some(f) = folder.as_ref() {
        let p = PathBuf::from(f);
        if enabled && !p.exists() {
            return Err("backup folder is not currently reachable (connect the drive first)".into());
        }
    }
    let cfg_path = state_config_path(&app, &state)?;
    let mut cfg = read_config(&cfg_path);
    cfg.backup.enabled = enabled;
    cfg.backup.folder = folder;
    cfg.backup.interval_hours = interval_hours.unwrap_or(cfg.backup.interval_hours).max(1);
    write_config(&cfg_path, &cfg)?;
    Ok(cfg)
}

fn relative_display(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn is_hidden_or_vendor(entry: &DirEntry) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    !(name.starts_with('.') || name == "node_modules")
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = fs::File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}

fn sanitize_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == ' ' || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let trimmed = cleaned.trim().trim_matches('-').trim().to_string();
    if trimmed.is_empty() { "Obsidian Vault".into() } else { trimmed }
}

fn count_note_features(text: &str) -> (usize, usize, bool) {
    let wiki = Regex::new(r"\[\[([^\]]+)\]\]").expect("valid regex");
    let tag = Regex::new(r"(?m)(?:^|\s)#([A-Za-z0-9_/-]{2,64})").expect("valid regex");
    let links = wiki.captures_iter(text).count();
    let tags = tag.captures_iter(text).count();
    let frontmatter = text.starts_with("---\n") || text.starts_with("---\r\n");
    (links, tags, frontmatter)
}

fn scan_import(source: &Path, target_vault: &Path, dry_run: bool) -> Result<ImportPlan, String> {
    let source = source.canonicalize().map_err(|e| format!("cannot read source vault: {e}"))?;
    let target_vault = target_vault.canonicalize().map_err(|e| format!("cannot read target vault: {e}"))?;
    if source == target_vault || target_vault.starts_with(&source) || source.starts_with(&target_vault) {
        return Err("source and target vaults must be separate, non-nested folders".into());
    }
    let source_name = source
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Obsidian Vault".into());
    let import_root_name = sanitize_name(&source_name);
    let import_root = target_vault.join("Imported").join(&import_root_name);

    let mut operations = Vec::new();
    let mut notes = 0usize;
    let mut attachments = 0usize;
    let mut total_bytes = 0u64;
    let mut wikilinks = 0usize;
    let mut tags = 0usize;
    let mut frontmatter_notes = 0usize;
    let mut creates = 0usize;
    let mut updates = 0usize;
    let mut skips = 0usize;

    for entry in WalkDir::new(&source).follow_links(false).into_iter().filter_entry(is_hidden_or_vendor) {
        let entry = entry.map_err(|e| format!("walk source: {e}"))?;
        if entry.depth() == 0 || !entry.file_type().is_file() {
            continue;
        }
        let src = entry.path();
        let rel = src.strip_prefix(&source).map_err(|e| e.to_string())?;
        if rel.components().any(|c| matches!(c, Component::ParentDir)) {
            continue;
        }
        let is_note = src.extension().and_then(|s| s.to_str()).map(|e| e.eq_ignore_ascii_case("md")).unwrap_or(false);
        let target = import_root.join(rel);
        let bytes = entry.metadata().map_err(|e| e.to_string())?.len();
        let hash = sha256_file(src)?;
        let action = if target.exists() {
            match sha256_file(&target) {
                Ok(existing) if existing == hash => "skip",
                _ => "update",
            }
        } else {
            "create"
        };
        match action {
            "create" => creates += 1,
            "update" => updates += 1,
            _ => skips += 1,
        }
        if is_note {
            notes += 1;
            if let Ok(text) = fs::read_to_string(src) {
                let (w, t, fm) = count_note_features(&text);
                wikilinks += w;
                tags += t;
                frontmatter_notes += usize::from(fm);
            }
        } else {
            attachments += 1;
        }
        total_bytes += bytes;
        operations.push(ImportOperation {
            source: rel.to_string_lossy().replace('\\', "/"),
            target: relative_display(&target_vault, &target),
            kind: if is_note { "note" } else { "attachment" }.into(),
            action: action.into(),
            bytes,
            sha256: hash,
        });
    }

    if !dry_run {
        for op in &operations {
            let src = source.join(&op.source);
            let dst = target_vault.join(&op.target);
            if op.action == "skip" {
                continue;
            }
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
            }
            fs::copy(&src, &dst).map_err(|e| format!("copy {} → {}: {e}", src.display(), dst.display()))?;
        }
        let meta_dir = target_vault.join(".vault-desktop/imports");
        fs::create_dir_all(&meta_dir).map_err(|e| format!("create import metadata dir: {e}"))?;
        let manifest = serde_json::json!({
            "importedAt": Utc::now().to_rfc3339(),
            "source": source,
            "targetRoot": import_root,
            "notes": notes,
            "attachments": attachments,
            "operations": operations,
        });
        let mut file = fs::File::create(meta_dir.join(format!("{}.json", import_root_name.replace(' ', "-"))))
            .map_err(|e| format!("write import manifest: {e}"))?;
        file.write_all(serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?.as_bytes())
            .map_err(|e| format!("write import manifest: {e}"))?;
    }

    operations.sort_by(|a, b| a.source.cmp(&b.source));
    Ok(ImportPlan {
        source: source.display().to_string(),
        target_vault: target_vault.display().to_string(),
        target_root: relative_display(&target_vault, &import_root),
        import_root_name,
        notes,
        attachments,
        total_bytes,
        wikilinks,
        tags,
        frontmatter_notes,
        creates,
        updates,
        skips,
        dry_run,
        operations,
    })
}

#[tauri::command]
async fn import_obsidian(source: String, target_vault: String, dry_run: bool) -> Result<ImportPlan, String> {
    tauri::async_runtime::spawn_blocking(move || scan_import(Path::new(&source), Path::new(&target_vault), dry_run))
        .await
        .map_err(|e| format!("import task failed: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CopyStats {
    files: usize,
    bytes: u64,
}

fn copy_tree(source: &Path, target: &Path) -> Result<CopyStats, String> {
    let mut stats = CopyStats { files: 0, bytes: 0 };
    for entry in WalkDir::new(source).follow_links(false) {
        let entry = entry.map_err(|e| format!("walk vault: {e}"))?;
        if entry.depth() == 0 {
            continue;
        }
        let rel = entry.path().strip_prefix(source).map_err(|e| e.to_string())?;
        let rel_text = rel.to_string_lossy();
        // Rebuildable database files make snapshots large and are unsafe to copy
        // mid-write. Config/templates under .engram are still copied as files.
        if rel_text == ".engram/index.db" || rel_text == ".engram/index.db-wal" || rel_text == ".engram/index.db-shm" {
            continue;
        }
        let dst = target.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&dst).map_err(|e| format!("create {}: {e}", dst.display()))?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
            }
            fs::copy(entry.path(), &dst).map_err(|e| format!("copy {}: {e}", entry.path().display()))?;
            stats.files += 1;
            stats.bytes += entry.metadata().map_err(|e| e.to_string())?.len();
        }
    }
    Ok(stats)
}

fn perform_backup(vault_path: &Path, backup_folder: &Path) -> Result<BackupResult, String> {
    if !vault_path.exists() {
        return Err("vault folder does not exist".into());
    }
    if !backup_folder.exists() {
        return Err("backup folder is not reachable; connect the external drive".into());
    }
    let started = Utc::now();
    let started_at = started.to_rfc3339();
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let mut snapshot = backup_folder.join(format!("VAULT-backup-{stamp}"));
    if snapshot.exists() {
        snapshot = backup_folder.join(format!("VAULT-backup-{stamp}-{}", std::process::id()));
    }
    fs::create_dir_all(&snapshot).map_err(|e| format!("create snapshot folder: {e}"))?;
    let began = SystemTime::now();
    let stats = copy_tree(vault_path, &snapshot)?;
    let finished = Utc::now();
    let result = BackupResult {
        snapshot_path: snapshot.display().to_string(),
        files: stats.files,
        bytes: stats.bytes,
        started_at: started_at.clone(),
        finished_at: finished.to_rfc3339(),
        duration_ms: began.elapsed().map(|d| d.as_millis()).unwrap_or(0),
    };
    let manifest = serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?;
    fs::write(snapshot.join("snapshot-manifest.json"), manifest).map_err(|e| format!("write snapshot manifest: {e}"))?;
    Ok(result)
}

fn update_last_backup(config_path: &Path) -> Result<(), String> {
    let mut cfg = read_config(config_path);
    cfg.backup.last_backup = Some(Utc::now().to_rfc3339());
    write_config(config_path, &cfg)
}

fn backup_due(cfg: &DesktopConfig) -> bool {
    if !cfg.backup.enabled || cfg.backup.folder.is_none() || cfg.vault_path.is_none() {
        return false;
    }
    let Some(last) = cfg.backup.last_backup.as_ref() else { return true };
    let Ok(ts) = DateTime::parse_from_rfc3339(last) else { return true };
    let elapsed = Utc::now().signed_duration_since(ts.with_timezone(&Utc));
    elapsed.num_seconds() >= (cfg.backup.interval_hours.max(1) * 3600) as i64
}

fn run_scheduled_backup(config_path: &Path) -> Result<Option<BackupResult>, String> {
    let cfg = read_config(config_path);
    if !backup_due(&cfg) {
        return Ok(None);
    }
    if BACKUP_ACTIVE.swap(true, Ordering::SeqCst) {
        return Ok(None);
    }
    let result = (|| {
        let vault = PathBuf::from(cfg.vault_path.clone().expect("checked"));
        let folder = PathBuf::from(cfg.backup.folder.clone().expect("checked"));
        if !folder.exists() {
            return Ok(None);
        }
        let result = perform_backup(&vault, &folder)?;
        update_last_backup(config_path)?;
        Ok(Some(result))
    })();
    BACKUP_ACTIVE.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
async fn backup_now(app: AppHandle, state: State<'_, AppState>) -> Result<BackupResult, String> {
    let cfg_path = state_config_path(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = read_config(&cfg_path);
        let vault = cfg.vault_path.ok_or_else(|| "choose a vault folder first".to_string())?;
        let folder = cfg.backup.folder.ok_or_else(|| "choose a backup folder first".to_string())?;
        if BACKUP_ACTIVE.swap(true, Ordering::SeqCst) {
            return Err("a backup is already running".into());
        }
        let result = (|| {
            let r = perform_backup(Path::new(&vault), Path::new(&folder))?;
            update_last_backup(&cfg_path)?;
            Ok(r)
        })();
        BACKUP_ACTIVE.store(false, Ordering::SeqCst);
        result
    })
    .await
    .map_err(|e| format!("backup task failed: {e}"))?
}

fn start_backup_scheduler(config_path: PathBuf) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(60));
        let _ = run_scheduled_backup(&config_path);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            desktop_state,
            set_vault_path,
            set_backup_config,
            start_engine,
            stop_engine,
            engine_status,
            import_obsidian,
            backup_now
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                let _ = apply_vibrancy(&window, NSVisualEffectMaterial::Sidebar, None, Some(8.0));
            }
            let path = config_path(&app.handle())?;
            *app.state::<AppState>().config_path.lock().map_err(|e| e.to_string())? = Some(path.clone());
            start_backup_scheduler(path);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if let Some(state) = app_handle.try_state::<AppState>() {
                if let Ok(mut engine) = state.engine.lock() {
                    stop_child(&mut engine);
                }
            }
        }
    });
}
