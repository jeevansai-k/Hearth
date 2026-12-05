// Hearth desktop app: shows activity, manages rules, and asks the user about
// new connections on behalf of hearthd.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icons;
mod link;
mod system;

use hearth_proto::Prompt;
use link::{Link, LinkState};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, Wry};

struct TrayItems {
    pause: MenuItem<Wry>,
    enabled: Mutex<Option<bool>>,
}

#[tauri::command]
async fn fw_request(link: State<'_, Link>, body: Value) -> Result<Value, String> {
    link.request(body).await
}

#[tauri::command]
fn fw_link(link: State<'_, Link>) -> LinkState {
    link.state()
}

#[tauri::command]
fn fw_prompts(link: State<'_, Link>) -> Vec<Prompt> {
    link.prompts.lock().unwrap().clone()
}

#[tauri::command]
async fn app_icon(path: Option<String>, name: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || icons::lookup(path.as_deref(), name.as_deref()))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn install_service() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(system::install_service)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn app_info() -> Value {
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "appimage": system::in_appimage(),
        "autostart": system::autostart_enabled(),
    })
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<bool, String> {
    system::set_autostart(enabled)?;
    Ok(system::autostart_enabled())
}

#[tauri::command]
fn show_main(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn show_prompt_window(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = handle.get_webview_window("prompt") {
            let _ = w.show();
            let _ = w.set_focus();
            return;
        }
        let built = WebviewWindowBuilder::new(&handle, "prompt", WebviewUrl::App("prompt.html".into()))
            .title("Hearth — Connection Request")
            .inner_size(440.0, 420.0)
            .resizable(false)
            .decorations(false)
            .always_on_top(true)
            .background_color(tauri::window::Color(31, 27, 29, 255))
            .center()
            .focused(true)
            .build();
        if let Ok(w) = built {
            let w2 = w.clone();
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = w2.hide();
                }
            });
        }
    });
}

pub fn hide_prompt_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("prompt") {
        let _ = w.hide();
    }
}

/// Keeps the tray's Pause/Resume item in step with the service.
pub fn sync_tray(app: &AppHandle, enabled: Option<bool>) {
    let Some(items) = app.try_state::<TrayItems>() else { return };
    let mut current = items.enabled.lock().unwrap();
    if *current == enabled {
        return;
    }
    *current = enabled;
    let (text, on) = match enabled {
        Some(true) => ("Pause Protection", true),
        Some(false) => ("Resume Protection", true),
        None => ("Service Not Running", false),
    };
    let _ = items.pause.set_text(text);
    let _ = items.pause.set_enabled(on);
}

fn toggle_protection(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let link = app.state::<Link>();
        let Ok(status) = link.request(json!({"type": "get_status"})).await else { return };
        let mut config = status["config"].clone();
        let enabled = config["enabled"].as_bool().unwrap_or(true);
        config["enabled"] = json!(!enabled);
        let _ = link.request(json!({"type": "set_config", "config": config})).await;
    });
}

fn main() {
    let background = std::env::args().any(|a| a == "--background");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
        .manage(Link::default())
        .invoke_handler(tauri::generate_handler![
            fw_request,
            fw_link,
            fw_prompts,
            app_icon,
            install_service,
            app_info,
            set_autostart,
            show_main,
            quit_app
        ])
        .setup(move |app| {
            let open = MenuItem::with_id(app, "open", "Open Hearth", true, None::<&str>)?;
            let pause = MenuItem::with_id(app, "pause", "Service Not Running", false, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Hearth", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&open, &pause, &sep, &quit])?;
            app.manage(TrayItems { pause, enabled: Mutex::new(None) });
            let mut tray = TrayIconBuilder::with_id("hearth")
                .tooltip("Hearth")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main_window(app),
                    "pause" => toggle_protection(app),
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            if let Some(main) = app.get_webview_window("main") {
                let m = main.clone();
                main.on_window_event(move |e| {
                    // Closing hides the window; the app stays in the tray to answer prompts.
                    if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                        api.prevent_close();
                        let _ = m.hide();
                    }
                });
                if !background {
                    let _ = main.show();
                }
            }
            link::spawn(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Hearth");
}
