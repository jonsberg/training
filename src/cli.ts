import { Diary } from "./database.ts";
import { exportData, restoreData } from "./import-export.ts";

const [command, path, ...extra] = process.argv.slice(2);
try {
  if (extra.length || !["export", "restore"].includes(command) || (command === "restore" && !path)) {
    throw new Error("Usage: export [path] | restore <path>");
  }
  const diary = new Diary(undefined, { initialize: command !== "restore" });
  try {
    switch (command) {
      case "export":
        if (path === "-") {
          console.log(JSON.stringify(diary.snapshot(), null, 2));
        } else {
          console.log(exportData(diary, path));
        }
        break;
      case "restore": console.log(restoreData(diary, path)); break;
      default: throw new Error("Unknown command");
    }
  } finally {
    diary.db.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
