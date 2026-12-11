(() => {
  "use strict";
  const button = document.getElementById("offlineWorkspaceBtn");
  const workerURL = new URL("/offline-service-worker.js",location.origin).href;
  const supportsWorker = "serviceWorker" in navigator && window.isSecureContext
    && !document.documentElement.hasAttribute("data-native-offline-bundle")
    && window.__DMATE_NATIVE_OFFLINE_AVAILABLE__ !== true;
  let opening = false, checking = false, checkAgain = false, preparation = null;
  function clearPreparationNotice() {
    document.getElementById("offlinePreparationStatus")?.remove();
  }
  async function shellIsCached() {
    if (!supportsWorker || !("caches" in window)) return false;
    try {
      const registration = await navigator.serviceWorker.getRegistration(location.origin + "/");
      if (registration?.active?.scriptURL !== workerURL) return false;
      const names = (await caches.keys()).filter(name => name.startsWith("dmate-offline-shell-"));
      for (const name of names) {
        const response = await (await caches.open(name)).match("/offline");
        const complete = await (await caches.open(name)).match("/__dmate_offline_ready__/"+name);
        if (response?.ok && complete?.ok) return true;
      }
    } catch (_) { /* A blocked cache must not turn a loaded page into a network error. */ }
    return false;
  }
  async function prepareOfflineResources() {
    if (!supportsWorker) return;
    // Ask the browser to protect this origin's Cache Storage and IndexedDB
    // from automatic eviction when persistent storage is available.
    try {
      if (navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
    } catch (_) {}
    if (!preparation) preparation = navigator.serviceWorker.register(workerURL,{scope:"/"})
      .then(registration => {
        if (navigator.onLine) {
          registration.active?.postMessage({type:"dmate:prepare-offline"});
          // Existing clients should discover the new release immediately;
          // a first install already has an installing worker and needs no
          // second update/download job competing with its initial preparation.
          if (registration.active && !registration.installing && !registration.waiting)
            void registration.update().catch(() => {});
        }
        return registration;
      }).catch(error => {
        console.warn("DMate 离线资源准备失败：",error);
        preparation = null;
      });
    return preparation;
  }
  async function automaticallyOpenOffline() {
    // New native hosts own their bundled fallback. Older clients still use the
    // browser cache path; a user-agent string alone is not a capability signal.
    if (!button || navigator.onLine || opening
      || window.__DMATE_NATIVE_OFFLINE_AVAILABLE__ === true) return;
    if (checking) { checkAgain = true; return; }
    checking = true;
    try {
      if (!await shellIsCached()) {
        return;
      }
      if (!navigator.onLine) await openOfflineWorkspace(true);
    } finally {
      checking = false;
      if (checkAgain) { checkAgain = false; void automaticallyOpenOffline(); }
    }
  }
  async function openOfflineWorkspace(automatic = false) {
    if (opening) return;
    opening = true;
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    // Opening local mode never copies the signed-in account's cloud records.
    // ZIP export/import is the explicit transfer mechanism between the modes.
    clearPreparationNotice();
    // Draft checkpoint listeners can run before navigation; pagehide remains
    // the final synchronous checkpoint for the existing conversation state.
    window.dispatchEvent(new CustomEvent("dmate:before-offline-navigation",{detail:{automatic}}));
    if (automatic && window.DMateAccountOcrDrafts?.flush) {
      let timer;
      try {
        await Promise.race([
          Promise.resolve().then(() => window.DMateAccountOcrDrafts.flush()).catch(() => {}),
          new Promise(resolve => { timer = setTimeout(resolve,750); })
        ]);
      } finally { clearTimeout(timer); }
    }
    if (automatic) window.location.replace("/offline");
    else window.location.assign("/offline");
  }
  if (button) {
    // Removing the native title also invalidates an already-held tooltip
    // through ui-tooltip's title observer. aria-label remains available.
    button.removeAttribute("title");
    button.addEventListener("click", () => { void openOfflineWorkspace(); });
  }
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    opening = false;
    if (button) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
    void automaticallyOpenOffline();
  });
  window.addEventListener("offline",() => { void automaticallyOpenOffline(); });
  window.addEventListener("online",async() => {
    clearPreparationNotice();
    preparation = null;
    if (!supportsWorker) return;
    if (document.documentElement.hasAttribute("data-offline-workspace")) {
      void prepareOfflineResources();
      return;
    }
    try {
      const registration = await navigator.serviceWorker.getRegistration("/");
      if (registration) void prepareOfflineResources();
    } catch (_) {}
  });
  if (supportsWorker) {
    navigator.serviceWorker.addEventListener("controllerchange",() => { void automaticallyOpenOffline(); });
    navigator.serviceWorker.addEventListener("message",event => {
      if (event.source?.scriptURL === workerURL && event.data?.type === "dmate:offline-ready")
        void automaticallyOpenOffline();
    });
  }
  // Keep cache downloads off the critical startup path. Prepare the shell
  // after the offline workspace is usable, or after a bounded wait if storage
  // initialization is still pending.
  function scheduleOfflinePreparation() {
    if (!supportsWorker) return;
    const start = () => {
      const deadline = Date.now() + 30000;
      const check = () => {
        if (!navigator.onLine) return;
        if (document.documentElement.dataset.offlineReady === "true" || Date.now() >= deadline) {
          void prepareOfflineResources();
          return;
        }
        setTimeout(check, 250);
      };
      check();
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, {once:true});
  }
  if (document.documentElement.hasAttribute("data-offline-workspace")) scheduleOfflinePreparation();
  void automaticallyOpenOffline();
})();
