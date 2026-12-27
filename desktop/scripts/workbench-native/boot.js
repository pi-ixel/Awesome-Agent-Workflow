/* global window, location, localStorage, sessionStorage, document, performance */
import { invoke } from "@tauri-apps/api/core";
const stage = (stage, ok) => invoke("i1_event", { stage, ok });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) =>
  stage(
    String(msg)
      .slice(0, 125)
      .replace(/[\r\n]+/g, " "),
    false,
  );
window.addEventListener("error", (e) => void fail("error " + e.message));
window.addEventListener(
  "unhandledrejection",
  (e) => void fail("rejection " + e.reason),
);
(async () => {
  const { root, mode } = window.I1;
  if (
    location.host !== "tauri.localhost" ||
    !window.__TAURI_INTERNALS__ ||
    !window.chrome?.webview ||
    localStorage.length !== 0 ||
    sessionStorage.length !== 0 ||
    document.cookie
  )
    throw Error("instance not fresh");
  if (
    !document
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.content.includes(
        "connect-src ipc: http://ipc.localhost https://ipc.localhost;",
      )
  )
    throw Error("missing CSP");
  await stage("local-only origin, isolated WebView2, empty storage");
  if (mode === "preflight") {
    await sleep(2500);
    if (
      performance
        .getEntriesByType("resource")
        .some(
          (r) =>
            !["tauri.localhost", "ipc.localhost"].includes(
              new URL(r.name).hostname,
            ),
        )
    )
      throw Error("nonlocal resource");
    await stage("preflight-pass", true);
    return;
  }
  await (await import("./app.js")).run(mode, root, stage, sleep);
})().catch(fail);
