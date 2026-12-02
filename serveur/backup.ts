import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

// Consistent copy of the database while the site is running (SQLite online backup API).
// Never a plain file copy: with WAL, part of the data is still in sutom.db-wal.
export async function backupDatabase(source: string, destination: string): Promise<void> {
  if (!fs.existsSync(source)) throw new Error(`Database not found: ${source}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const db = new Database(source, { fileMustExist: true });
  try {
    await db.backup(destination);
  } finally {
    db.close();
  }
  const copy = new Database(destination, { readonly: true });
  try {
    const check = copy.pragma("integrity_check", { simple: true });
    if (check !== "ok") throw new Error(`Corrupt backup: ${check}`);
  } finally {
    copy.close();
  }
}

// node dist/serveur/backup.js <database> <backup file>
if (require.main === module) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination) {
    console.error("Usage: node dist/serveur/backup.js <database> <backup file>");
    process.exit(2);
  }
  backupDatabase(source, destination).then(
    () => console.log(`Backup written: ${destination}`),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  );
}
