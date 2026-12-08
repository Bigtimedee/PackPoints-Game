import { createRoot } from "react-dom/client";
import App from "./App";
import { installStaleBuildGuards } from "./lib/staleBuildClient";
import "./index.css";

installStaleBuildGuards();

// Takes the static legal footer (index.html) out of layout. See index.css.
document.body.classList.add("app-mounted");

// Evict any service worker left by the pre-Railway deployment of this domain
// (this app registers none, so ANY registration is foreign). Without this, a
// legacy worker keeps serving the old app shell indefinitely. One guarded
// reload so the tab re-fetches from the network once the worker is gone.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then(async (regs) => {
      if (regs.length === 0) return;
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      if (window.caches) {
        const keys = await caches.keys().catch(() => [] as string[]);
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
      if (!sessionStorage.getItem("legacy-sw-purged")) {
        sessionStorage.setItem("legacy-sw-purged", "1");
        window.location.reload();
      }
    })
    .catch(() => {});
}

// build: 2026-04-15
// The server HTML paints first. #seo-content is outside #root, so this render
// does not delete it. app-ready covers it with the shell on the next frame.
function mountApp() {
  document.body.classList.add("app-ready");
  createRoot(document.getElementById("root")!).render(<App />);
}
requestAnimationFrame(() => {
  requestAnimationFrame(mountApp);
});
