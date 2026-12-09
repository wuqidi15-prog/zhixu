import fs from "node:fs";
import path from "node:path";
import archiver from "archiver";
import { config } from "./config.js";
import { createDatabaseSnapshot } from "./db.js";

export interface BackupInfo {
  name: string;
  size: number;
  createdAt: string;
}

function archiveFiles(outputPath: string, databaseSnapshot: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver("zip", { zlib: { level: 6 } });
    output.on("close", resolve);
    output.on("error", reject);
    archive.on("error", reject);
    archive.pipe(output);
    archive.file(databaseSnapshot, { name: "app.sqlite" });
    archive.directory(path.join(config.dataDir, "attachments"), "attachments");
    void archive.finalize();
  });
}

export function listBackups(): BackupInfo[] {
  const directory = path.join(config.dataDir, "backups");
  return fs.readdirSync(directory)
    .filter((name) => /^my-checklist-\d{4}-\d{2}-\d{2}T.*\.zip$/.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(directory, name));
      return { name, size: stat.size, createdAt: stat.birthtime.toISOString() };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

export async function createBackup(): Promise<BackupInfo> {
  const stamp = new Date().toISOString().replace(/:/g, "-");
  const directory = path.join(config.dataDir, "backups");
  const snapshot = path.join(config.dataDir, "temp", `snapshot-${stamp}.sqlite`);
  const output = path.join(directory, `my-checklist-${stamp}.zip`);
  await createDatabaseSnapshot(snapshot);
  try {
    await archiveFiles(output, snapshot);
  } finally {
    fs.rmSync(snapshot, { force: true });
  }
  const backups = listBackups();
  for (const old of backups.slice(config.backupCount)) {
    fs.rmSync(path.join(directory, old.name), { force: true });
  }
  return listBackups().find((item) => item.name === path.basename(output))!;
}

export function verifyBackup(name: string): BackupInfo {
  if (!/^my-checklist-\d{4}-\d{2}-\d{2}T.*\.zip$/.test(name)) throw new Error("备份名称无效");
  const fullPath = path.join(config.dataDir, "backups", name);
  const stat = fs.statSync(fullPath);
  if (stat.size < 100) throw new Error("备份文件不完整");
  return { name, size: stat.size, createdAt: stat.birthtime.toISOString() };
}

let lastBackupDate = "";
export async function runNightlyBackup(now = new Date()): Promise<void> {
  const today = now.toISOString().slice(0, 10);
  if (now.getHours() < 2 || lastBackupDate === today) return;
  await createBackup();
  lastBackupDate = today;
}
