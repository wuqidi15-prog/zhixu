import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { APP_NAME, BRAND_TAGLINE } from "../src/shared/branding";

const version = "20261004-purple1";
it.each([["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]] as const)("%s is an opaque square PNG of the required size", (name, size) => {
  const png = readFileSync(`public/${name}`);
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png.readUInt32BE(16)).toBe(size);
  expect(png.readUInt32BE(20)).toBe(size);
  expect(png[25]).toBe(2); // RGB, no transparent corners: the OS applies its own mask.
});

it("keeps the approved icon version consistent without changing the app identity", () => {
  const html = readFileSync("index.html", "utf8");
  const config = readFileSync("vite.config.ts", "utf8");
  const app = readFileSync("src/client/App.tsx", "utf8");
  const push = readFileSync("public/push-handler.js", "utf8");
  for (const content of [html, config, app, push]) expect(content).toContain(`/icon-192.png?v=${version}`);
  expect(APP_NAME).toBe("知序");
  expect(BRAND_TAGLINE).toBe("心里有数，做事有序");
  expect(html).toContain(`<title>${APP_NAME}</title>`);
  expect(html).toContain(`/apple-touch-icon.png?v=${version}`);
  expect(config).toContain(`short_name: APP_NAME`);
  for (const content of [html, config, app, push]) expect(content).not.toContain("我的清单");
  expect(config).toContain(`id: "/"`);
  expect(config).toContain(`start_url: "/"`);
  expect(config).toContain(`/^v$/`);
  expect(app.match(/className="brand-mark(?: small)?"[^>]*><img /g)).toHaveLength(4);
});
