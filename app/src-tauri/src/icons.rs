//! Finds the desktop icon for a program, so prompts and lists show the real app
//! icon instead of a generic one.

use base64::Engine;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

struct Index {
    /// executable basename / desktop id / WM class (lowercase) → Icon= value
    by_key: HashMap<String, String>,
}

static INDEX: OnceLock<Index> = OnceLock::new();
static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| "/".into())
}

fn data_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![home().join(".local/share")];
    let xdg = std::env::var("XDG_DATA_DIRS").unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
    dirs.extend(xdg.split(':').filter(|s| !s.is_empty()).map(PathBuf::from));
    for extra in ["/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop", "/usr/share"] {
        dirs.push(extra.into());
    }
    dirs.push(home().join(".local/share/flatpak/exports/share"));
    dirs.dedup();
    dirs
}

fn build_index() -> Index {
    let mut by_key = HashMap::new();
    for dir in data_dirs() {
        let Ok(entries) = std::fs::read_dir(dir.join("applications")) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("desktop") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let mut icon = None;
            let mut keys = Vec::new();
            let mut in_main = false;
            for line in text.lines() {
                let line = line.trim();
                if line.starts_with('[') {
                    in_main = line == "[Desktop Entry]";
                    continue;
                }
                if !in_main {
                    continue;
                }
                if let Some(v) = line.strip_prefix("Icon=") {
                    icon = Some(v.trim().to_string());
                } else if let Some(v) = line.strip_prefix("Exec=").or_else(|| line.strip_prefix("TryExec=")) {
                    let mut words = v.split_whitespace().filter(|w| !w.contains('=') && *w != "env");
                    if let Some(first) = words.next() {
                        let first = first.trim_matches('"');
                        let base = first.rsplit('/').next().unwrap_or(first);
                        if base == "flatpak" {
                            // flatpak run --command=x org.app.Id
                            if let Some(id) = v.split_whitespace().rev().find(|w| w.contains('.') && !w.starts_with('-') && !w.starts_with('@')) {
                                keys.push(id.to_lowercase());
                            }
                        } else {
                            keys.push(base.to_lowercase());
                        }
                    }
                } else if let Some(v) = line.strip_prefix("StartupWMClass=") {
                    keys.push(v.trim().to_lowercase());
                }
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                keys.push(stem.to_lowercase());
                if let Some(last) = stem.rsplit('.').next() {
                    keys.push(last.to_lowercase());
                }
            }
            if let Some(icon) = icon {
                for k in keys {
                    by_key.entry(k).or_insert_with(|| icon.clone());
                }
            }
        }
    }
    Index { by_key }
}

fn find_icon_file(icon: &str) -> Option<PathBuf> {
    if icon.starts_with('/') {
        return Path::new(icon).is_file().then(|| icon.into());
    }
    let themes = ["hicolor", "Pop", "Cosmic", "Adwaita", "breeze", "Papirus", "Yaru"];
    let sizes = ["scalable", "256x256", "128x128", "96x96", "64x64", "48x48", "512x512", "32x32"];
    let mut bases = vec![home().join(".local/share/icons"), home().join(".icons")];
    bases.extend(data_dirs().into_iter().map(|d| d.join("icons")));
    for base in &bases {
        for theme in themes {
            for size in sizes {
                for ext in ["svg", "png"] {
                    let p = base.join(theme).join(size).join("apps").join(format!("{icon}.{ext}"));
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
    }
    for ext in ["png", "svg"] {
        let p = PathBuf::from(format!("/usr/share/pixmaps/{icon}.{ext}"));
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn data_url(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() > 512 * 1024 {
        return None;
    }
    let mime = match path.extension()?.to_str()? {
        "svg" => "image/svg+xml",
        "png" => "image/png",
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Icon (as a data URL) for a process, looked up by executable path and name.
pub fn lookup(path: Option<&str>, name: Option<&str>) -> Option<String> {
    let mut keys: Vec<String> = Vec::new();
    if let Some(p) = path {
        if let Some(base) = p.rsplit('/').next() {
            keys.push(base.to_lowercase());
        }
        // /opt/google/chrome/chrome → "google-chrome", /usr/lib/firefox/firefox → "firefox"
        let parts: Vec<&str> = p.split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() >= 2 {
            keys.push(parts[parts.len() - 2].to_lowercase());
            keys.push(format!("{}-{}", parts[parts.len().saturating_sub(3)], parts[parts.len() - 2]).to_lowercase());
        }
    }
    if let Some(n) = name {
        keys.push(n.to_lowercase());
    }
    keys.dedup();
    let cache_key = keys.join("|");
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().unwrap().get(&cache_key) {
        return hit.clone();
    }
    let index = INDEX.get_or_init(build_index);
    let result = keys
        .iter()
        .find_map(|k| index.by_key.get(k).cloned().or_else(|| find_icon_file(k).map(|_| k.clone())))
        .and_then(|icon| find_icon_file(&icon))
        .and_then(|file| data_url(&file));
    cache.lock().unwrap().insert(cache_key, result.clone());
    result
}
