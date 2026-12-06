import fs from "fs";
import path from "path";
import { decalerDate } from "./dates";

// The friends' "Sutom tournament" Google Sheet history (#21), one TSV file per season in serveur/tests/fixtures/sheet/.
// Test and local development data only, never imported into production.
// Each row: grid number, one cell per player (a time as typed in the Sheet, MISS, or - for not played), the Sheet's winner (- = none).

export const SHEET_DIR = path.resolve(__dirname, "../../serveur/tests/fixtures/sheet");

export interface SheetDay {
  num: number;
  date: string; // YYYY-MM-DD of the grid
  cells: Array<string>;
  winner: string | null;
}

export interface SheetSeason {
  name: string; // file name without .tsv, e.g. 2026-09
  players: Array<string>;
  days: Array<SheetDay>;
}

// Grid 1 is 2022-01-08
export function gridDate(num: number): string {
  return decalerDate("2022-01-08", num - 1);
}

// "0:01:05", "00:01:05" or "18:31:40" → ms; MISS, - or anything else → null
export function sheetTime(cell: string): number | null {
  const match = /^(\d+):(\d\d):(\d\d)$/.exec(cell);
  return match ? (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000 : null;
}

export function readSheetSeason(file: string): SheetSeason {
  const lines = fs
    .readFileSync(path.join(SHEET_DIR, file), "utf8")
    .split(/\r?\n/)
    .filter((line) => line !== "" && !line.startsWith("#"));
  const header = lines[0].split("\t");
  const days = lines.slice(1).map((line) => {
    const cells = line.split("\t");
    if (cells.length !== header.length) throw new Error(`${file}, grid ${cells[0]}: ${cells.length} columns instead of ${header.length}`);
    const num = Number(cells[0]);
    const winner = cells[cells.length - 1];
    return { num, date: gridDate(num), cells: cells.slice(1, -1), winner: winner === "-" ? null : winner };
  });
  return { name: file.replace(/\.tsv$/, ""), players: header.slice(1, -1), days };
}

// All seasons, oldest first
export function readSheet(): Array<SheetSeason> {
  return fs
    .readdirSync(SHEET_DIR)
    .filter((file) => file.endsWith(".tsv"))
    .sort()
    .map(readSheetSeason);
}
