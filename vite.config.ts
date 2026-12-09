import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { APP_NAME } from "./src/shared/branding";
import { pdfNavigation } from "./src/client/pdf-navigation";

export default defineConfig({
  root: ".",
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon-192.png", "icon-512.png", "apple-touch-icon.png", "push-handler.js"],
      manifest: {
        id: "/",
        name: APP_NAME,
        short_name: APP_NAME,
        description: "私有、离线优先的个人任务清单",
        lang: "zh-CN",
        start_url: "/",
        display: "standalone",
        background_color: "#f7f8fb",
        theme_color: "#5b5bd6",
        icons: [
          { src: "/icon-192.png?v=20261004-purple1", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png?v=20261004-purple1", sizes: "512x512", type: "image/png" },
          { src: "/icon-512.png?v=20261004-purple1", sizes: "512x512", type: "image/png", purpose: "maskable" }
        ]
      },
      workbox: {
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // Versioned icon URLs must also resolve to their precached image offline.
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^v$/],
        importScripts: ["/push-handler.js"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/\?pdf=[a-zA-Z0-9-]+$/],
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: ({ sameOrigin, request, url }) => sameOrigin && request.mode === "navigate"
              && url.pathname === "/" && /^\?pdf=[a-zA-Z0-9-]+$/.test(url.search),
            handler: pdfNavigation
          },
          {
            // Leave the long-lived sync stream to the browser so an open calendar
            // cannot hold the previous worker active during a preview update.
            urlPattern: ({ url }) => url.pathname.startsWith("/api/") && url.pathname !== "/api/v1/sync/events",
            handler: "NetworkOnly"
          }
        ]
      }
    })
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8787"
    }
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true
  }
});
