//! Turning the service on (via pkexec) and "Open at login".

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::Command;

fn daemon_next_to_app() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let p = exe.parent()?.join("hearthd");
    p.is_file().then_some(p)
}

pub fn in_appimage() -> bool {
    std::env::var_os("APPIMAGE").is_some()
}

/// Installs (or starts) the service, asking for an administrator password.
pub fn install_service() -> Result<String, String> {
    let daemon = daemon_next_to_app().ok_or("The Hearth service program is missing from this app.")?;
    // Root cannot read inside an AppImage's FUSE mount, so stage a copy first.
    let target = if in_appimage() || daemon.starts_with("/tmp") {
        let dir = std::env::temp_dir().join(format!("hearth-setup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        let copy = dir.join("hearthd");
        std::fs::copy(&daemon, &copy).map_err(|e| e.to_string())?;
        std::fs::set_permissions(&copy, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        copy
    } else {
        daemon
    };
    let out = Command::new("pkexec")
        .arg(&target)
        .arg("install")
        .output()
        .map_err(|_| "pkexec is not installed, so Hearth can’t ask for an administrator password.".to_string())?;
    if target.starts_with(std::env::temp_dir()) {
        let _ = std::fs::remove_dir_all(target.parent().unwrap());
    }
    match out.status.code() {
        Some(0) => Ok(String::from_utf8_lossy(&out.stdout).trim().to_string()),
        Some(126) => Err("Cancelled.".into()),
        Some(127) => Err("Not authorized.".into()),
        _ => Err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
    }
}

fn autostart_file() -> PathBuf {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config"));
    base.join("autostart/hearth.desktop")
}

pub fn autostart_enabled() -> bool {
    match std::fs::read_to_string(autostart_file()) {
        Ok(text) => !text.lines().any(|l| l.trim() == "Hidden=true"),
        Err(_) => std::path::Path::new("/etc/xdg/autostart/hearth.desktop").exists(),
    }
}

pub fn set_autostart(enabled: bool) -> Result<(), String> {
    let exec = std::env::var("APPIMAGE")
        .ok()
        .or_else(|| std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "hearth".into());
    let file = autostart_file();
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let body = format!(
        "[Desktop Entry]\nType=Application\nName=Hearth\nComment=Asks before apps connect to the internet\nExec=\"{exec}\" --background\nIcon=hearth\nTerminal=false\nX-GNOME-Autostart-enabled={enabled}\nHidden={}\n",
        !enabled
    );
    std::fs::write(file, body).map_err(|e| e.to_string())
}
