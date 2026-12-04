// Talks to the Rust side when running inside the app; falls back to a demo
// service when the page is opened in a plain browser (design previews).

const T = window.__TAURI__;
export const inApp = !!T;

let mock = null;
async function getMock() {
  mock ??= await import("./mock.js");
  return mock;
}

export async function invoke(cmd, args = {}) {
  if (T) return T.core.invoke(cmd, args);
  return (await getMock()).invoke(cmd, args);
}

export async function listen(event, handler) {
  if (T) return T.event.listen(event, (e) => handler(e.payload));
  return (await getMock()).listen(event, handler);
}

/** Sends a request to the service: request("save_rule", { rule }). */
export function request(type, fields = {}) {
  return invoke("fw_request", { body: { type, ...fields } });
}

export function appWindow() {
  return T?.window?.getCurrentWindow?.() ?? null;
}
