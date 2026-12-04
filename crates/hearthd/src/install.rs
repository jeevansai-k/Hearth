//! `hearthd install|uninstall`: sets the service up on systems where
//! it was not installed by a package (the AppImage case).

use anyhow::{bail, Context, Result};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const SERVICE: &str = "hearthd.service";
const PACKAGED_UNIT: &str = "/usr/lib/systemd/system/hearthd.service";
const LOCAL_UNIT: &str = "/etc/systemd/system/hearthd.service";
const LOCAL_BIN: &str = "/usr/local/sbin/hearthd";

pub fn unit_file(bin: &str) -> String {
    format!(
        "[Unit]\n\
         Description=Hearth application firewall\n\
         Wants=network-pre.target\n\
         Before=network-pre.target\n\
         \n\
         [Service]\n\
         Type=simple\n\
         ExecStart={bin} run\n\
         ExecStopPost={bin} cleanup\n\
         Restart=on-failure\n\
         RestartSec=2\n\
         RuntimeDirectory=hearth\n\
         RuntimeDirectoryMode=0755\n\
         ConfigurationDirectory=hearth\n\
         NoNewPrivileges=yes\n\
         PrivateTmp=yes\n\
         ProtectHome=read-only\n\
         \n\
         [Install]\n\
         WantedBy=multi-user.target\n"
    )
}

fn require_root() -> Result<()> {
    if unsafe { libc::geteuid() } != 0 {
        bail!("this command must run as root (try: pkexec hearthd install)");
    }
    Ok(())
}

fn systemctl(args: &[&str]) -> Result<()> {
    let status = Command::new("systemctl").args(args).status().context("systemctl not found")?;
    if !status.success() {
        bail!("systemctl {} failed", args.join(" "));
    }
    Ok(())
}

pub fn install(from: Option<PathBuf>) -> Result<()> {
    require_root()?;
    if Path::new(PACKAGED_UNIT).exists() {
        // Installed from the .deb: just make sure it runs.
        systemctl(&["enable", "--now", SERVICE])?;
        println!("Hearth service enabled.");
        return Ok(());
    }
    let src = match from {
        Some(p) => p,
        None => std::env::current_exe()?,
    };
    if src != Path::new(LOCAL_BIN) {
        std::fs::create_dir_all("/usr/local/sbin")?;
        let tmp = format!("{LOCAL_BIN}.new");
        std::fs::copy(&src, &tmp).with_context(|| format!("cannot copy {}", src.display()))?;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))?;
        std::fs::rename(&tmp, LOCAL_BIN)?;
    }
    std::fs::write(LOCAL_UNIT, unit_file(LOCAL_BIN))?;
    systemctl(&["daemon-reload"])?;
    systemctl(&["enable", SERVICE])?;
    systemctl(&["restart", SERVICE])?;
    println!("Hearth service installed to {LOCAL_BIN} and started.");
    Ok(())
}

pub fn uninstall() -> Result<()> {
    require_root()?;
    let _ = systemctl(&["disable", "--now", SERVICE]);
    if Path::new(LOCAL_UNIT).exists() {
        std::fs::remove_file(LOCAL_UNIT)?;
        let _ = std::fs::remove_file(LOCAL_BIN);
        let _ = systemctl(&["daemon-reload"]);
    }
    let _ = crate::nft::remove();
    println!("Hearth service stopped and removed. Rules in /etc/hearth were kept.");
    Ok(())
}
