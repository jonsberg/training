import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir, Diary } from "./database.ts";

export function exportData(db: Diary, path?: string) {
  const destination = path ?? join(dataDir, "backups", `training-export-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const content = JSON.stringify(db.snapshot(), null, 2) + "\n";
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, content, { flag: "wx", mode: 0o600 });
  return { path: destination };
}

export function restoreData(db: Diary, path: string) {
  db.restore(JSON.parse(readFileSync(path, "utf8")));
  return { restored: true };
}
