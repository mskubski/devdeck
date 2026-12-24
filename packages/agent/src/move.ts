import fs from 'node:fs';

/** Umbenennen mit Wiederholung: Unter Windows hält ein Virenscanner frische Dateien manchmal kurz offen. */
export async function move(from: string, to: string): Promise<void> {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i >= 10) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
