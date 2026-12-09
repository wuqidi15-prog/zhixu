// Build only from program sources. The developer's running dist, .env and data
// directories are never inputs to the distribution.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import archiver from "archiver";
import { build as buildWeb } from "vite";

assert.ok(process.platform === "win32" && process.arch === "x64", "Build on Windows x64.");
const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const output = path.join(root, "outputs");
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(path.join(output, "windows-package-"));
const app = path.join(scratch, "application");
const dist = path.join(app, "dist");
await mkdir(dist, { recursive: true });

function run(binary, args) {
  const result = spawnSync(binary, args, { cwd: root, stdio: "inherit", windowsHide: true, shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(binary)} failed (${result.status})`);
}

async function collectFiles(dir, prefix = "") {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix + entry.name;
    const fullPath = path.join(dir, entry.name);
    assert.ok(!entry.isSymbolicLink(), `Refusing link: ${name}`);
    assert.ok(!/^(?:\.env(?:\..*)?|\.git|\.npmrc|\.codex|app\.sqlite.*)$/i.test(entry.name)
      && !/\.(?:sqlite(?:3|-wal|-shm)?|log|pem|key|pfx)$/i.test(entry.name), `Refusing private file: ${name}`);
    if (entry.isDirectory()) files.push(...await collectFiles(fullPath, name + "/"));
    else if (entry.isFile()) files.push(name);
    else throw new Error(`Unexpected file type: ${name}`);
  }
  return files.sort();
}

try {
  await buildWeb({ root, envDir: false, build: { outDir: path.join(dist, "client"),
    sourcemap: false, license: { fileName: "third-party-licenses.txt" } } });
  run(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.server.json", "--outDir", dist, "--sourceMap", "false"]);
  const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name, version, private: true, type: "module" }, null, 2) + "\n");
  run(process.execPath, ["scripts/stage-windows-runtime.mjs", app]);
  run(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "scripts/distribution/build.ps1", "-OutputDirectory", scratch]);

  const files = await collectFiles(scratch);
  const roots = [...new Set(files.map(file => file.split("/")[0]))].sort();
  assert.deepEqual(roots, ["application", "使用说明.txt", "打开知序.exe", "管理知序.exe"].sort(), "Unexpected files at ZIP root.");
  for (const needed of ["runtime/node.exe", "scripts/start-distribution.mjs", "dist/client/index.html", "dist/client/sw.js", "dist/server/index.js", "package.json"])
    assert.ok(files.includes("application/" + needed), `Missing ${needed}`);
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const releaseRoot = path.join(output, "知序分发");
  await mkdir(releaseRoot, { recursive: true });
  const release = await mkdtemp(path.join(releaseRoot, date + "-"));
  const zip = path.join(release, "知序-Windows-x64.zip");
  const partial = zip + ".partial";
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("warning", err => archive.destroy(err));
  const writing = pipeline(archive, createWriteStream(partial, { flags: "wx" }));
  for (const name of files) archive.file(path.join(scratch, name), { name });
  await Promise.all([writing, archive.finalize()]);
  await rename(partial, zip);
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(zip)) digest.update(chunk);
  console.log(JSON.stringify({ zip, files: files.length, bytes: (await stat(zip)).size, sha256: digest.digest("hex") }));
} finally {
  assert.equal(path.dirname(scratch), output);
  assert.ok(path.basename(scratch).startsWith("windows-package-"));
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
}
