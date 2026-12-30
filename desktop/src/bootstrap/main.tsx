if (new URLSearchParams(location.search).get("diagnostics") === "1") {
  void import("./diagnosticsMain.tsx");
} else {
  const retryKey = "aaw-desktop/startup-module-retried";
  void import("./migrateSessionFiles.tsx")
    .then(({ migrateSessionFiles }) => migrateSessionFiles())
    .then(() => import("./appMain.tsx"))
    .then(({ workbenchReady }) => workbenchReady)
    .then(() => sessionStorage.removeItem(retryKey))
    .catch((error: unknown) => {
      console.error("工作区启动失败", error);
      // Vite 重新预构建后旧模块 URL 会失效。仅在启动期间重新加载一次。
      if (
        import.meta.env.DEV &&
        error instanceof TypeError &&
        error.message.includes("Failed to fetch dynamically imported module") &&
        !sessionStorage.getItem(retryKey)
      ) {
        sessionStorage.setItem(retryKey, "1");
        location.reload();
        return;
      }
      const fallback =
        document.querySelector<HTMLTemplateElement>("#startup-failure")!;
      const root = document.getElementById("root")!;
      root.replaceChildren(fallback.content.cloneNode(true));
      const retry = root.querySelector<HTMLButtonElement>("[data-retry]")!;
      retry.onclick = () => location.reload();
      retry.focus();
      const exit = root.querySelector<HTMLButtonElement>("[data-exit]")!;
      // 工作台依赖可能仍不可用，此时只能使用桌面壳已注入的退出接口。
      const native = (
        window as Window & {
          __TAURI__?: {
            core: { invoke(command: "force_close"): Promise<void> };
          };
        }
      ).__TAURI__;
      if (native) {
        exit.hidden = false;
        exit.onclick = () => native.core.invoke("force_close");
      }
    });
}
