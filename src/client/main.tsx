import React from "react";
import ReactDOM from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import { App } from "./App";
import { PdfAttachmentPreview } from "./pdf-attachment-preview";
import "./styles.css";

const SERVICE_WORKER_UPDATE_INTERVAL_MS = 10_000;
let reloadingForServiceWorkerUpdate = false;

let updateServiceWorker: ((reloadPage?: boolean) => Promise<void>) | undefined;
updateServiceWorker = registerSW({
  immediate: true,
  onNeedRefresh() {
    void updateServiceWorker?.(true);
  },
  onRegisteredSW(_serviceWorkerUrl, registration) {
    if (!registration) {
      return;
    }

    let updateInProgress = false;
    const checkForUpdate = async () => {
      if (updateInProgress || !navigator.onLine) {
        return;
      }

      updateInProgress = true;
      try {
        await registration.update();
      } catch {
        // Keep the current offline version and retry on the next scheduled check.
      } finally {
        updateInProgress = false;
      }
    };

    const checkWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void checkForUpdate();
      }
    };

    void checkForUpdate();
    window.setInterval(() => void checkForUpdate(), SERVICE_WORKER_UPDATE_INTERVAL_MS);
    window.addEventListener("online", checkWhenVisible);
    window.addEventListener("focus", checkWhenVisible);
    window.addEventListener("pageshow", checkWhenVisible);
    document.addEventListener("visibilitychange", checkWhenVisible);
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadingForServiceWorkerUpdate) return;
    reloadingForServiceWorkerUpdate = true;
    window.location.reload();
  });
}

const pdfId = new URLSearchParams(window.location.search).get("pdf");
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {pdfId && /^[a-zA-Z0-9-]+$/.test(pdfId) ? <PdfAttachmentPreview id={pdfId} /> : <App />}
  </React.StrictMode>
);
