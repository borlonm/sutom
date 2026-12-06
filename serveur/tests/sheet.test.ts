// The friends' "Sutom tournament" Google Sheet as test data (issue #21): the app must rank its 929 days the way the Sheet did.
// Fixtures: serveur/tests/fixtures/sheet/<season>.tsv, one row per grid, times as typed in the Sheet.
import assert from "assert/strict";
import { describe, it } from "node:test";
import { dailyPoints } from "../scoring";
import fs from "fs";
import os from "os";
import path from "path";
import { ouvrirBdd } from "../bdd";
import { Contexte } from "../contexte";
import { seedSheetDatabase } from "../seedSheet";
import { readSheet, SheetDay, SheetSeason, sheetTime } from "../sheetFixtures";
import { standings } from "../standings";

// The app's points of a Sheet day: everyone in the Sheet is a member that day, no handicap
function appDay(season: SheetSeason, day: SheetDay) {
  const times = new Map<number, number>();
  day.cells.forEach((cell, index) => {
    const ms = sheetTime(cell);
    if (ms !== null) times.set(index, ms);
  });
  return dailyPoints(
    season.players.map((_, index) => index),
    times,
    () => 0
  );
}

function tally(season: SheetSeason, count: (day: SheetDay, index: number) => boolean): Record<string, number> {
  return Object.fromEntries(season.players.map((player, index) => [player, season.days.filter((day) => count(day, index)).length]));
}

const seasons = new Map(readSheet().map((season) => [season.name, season]));

describe("Google Sheet history (#21)", () => {
  it("has well-formed fixtures: consecutive grids, every cell a time, MISS or -", () => {
    assert.equal(seasons.size, 8);
    for (const [name, season] of seasons) {
      season.days.forEach((day, index) => {
        if (index > 0) assert.equal(day.num, season.days[index - 1].num + 1, `${name}: grid after ${season.days[index - 1].num}`);
        for (const cell of day.cells) assert.ok(cell === "MISS" || cell === "-" || sheetTime(cell) !== null, `${name}, grid ${day.num}: "${cell}"`);
        if (day.winner !== null) assert.ok(season.players.includes(day.winner), `${name}, grid ${day.num}: winner ${day.winner}`);
      });
    }
  });

  it("ranks first the Sheet's winner of every day (ties to the second share the win)", () => {
    let checked = 0;
    for (const [name, season] of seasons) {
      for (const day of season.days) {
        if (day.winner === null) continue;
        const points = appDay(season, day);
        const firsts = season.players.filter((_, index) => points.get(index)?.rank === 1);
        assert.ok(firsts.includes(day.winner), `${name}, grid ${day.num}: Sheet ${day.winner}, app ${firsts.join(" + ")}`);
        checked++;
      }
    }
    assert.equal(checked, 927);
  });

  it("counts the same wins as the Sheet's \"# TOP 1\" row in the 2026 seasons (ties count for each)", () => {
    const wins = (name: string) => {
      const season = seasons.get(name) as SheetSeason;
      return tally(season, (day, index) => appDay(season, day).get(index)?.rank === 1);
    };
    assert.deepEqual(wins("2026-01"), { Maxbo: 28, Laplancha: 13, Furt: 27, Corbo: 17, Dourti: 31, Fefe: 8 });
    assert.deepEqual(wins("2026-05"), { Maxbo: 35, Laplancha: 17, Furt: 24, Corbo: 11, Dourti: 38 });
    assert.deepEqual(wins("2026-09"), { Maxbo: 26, Laplancha: 14, Furt: 13, Corbo: 17, Dourti: 27 });
  });

  it("counts as MISS the Sheet's MISS/FAIL plus the days not played (2026-09)", () => {
    const season = seasons.get("2026-09") as SheetSeason;
    const sheetMissFail = { Maxbo: 1, Laplancha: 5, Furt: 4, Corbo: 15, Dourti: 0 };
    const notPlayed = tally(season, (day, index) => day.cells[index] === "-");
    const appMiss = tally(season, (day, index) => !appDay(season, day).get(index)?.found);
    for (const player of season.players) {
      assert.equal(appMiss[player], sheetMissFail[player as keyof typeof sheetMissFail] + notPlayed[player], player);
    }
  });

  it("gives the Sheet's points scale on a day with 5 players: 1 / 0.75 / 0.5 / 0.25 / 0", () => {
    const season = seasons.get("2026-09") as SheetSeason;
    const day = season.days.find((candidate) => candidate.num === 1698) as SheetDay; // 13 s, 17 s, 59 s, 26 s, 26 s
    const points = appDay(season, day);
    assert.deepEqual(
      season.players.map((_, index) => points.get(index)?.base),
      [1, 0.75, 0, 0.5, 0.5]
    );
  });
});

describe("Google Sheet seed for local development (#21)", () => {
  it("builds a database whose ranking matches the Sheet, and never overwrites a file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutom-seed-"));
    const target = path.join(dir, "sheet.db");
    const result = await seedSheetDatabase(target, path.join(dir, "no-archive.db"));
    assert.deepEqual([result.players, result.seasons, result.words], [6, 8, 0]);
    assert.ok(fs.readFileSync(result.accountsFile, "utf8").includes("- Dourti"));
    await assert.rejects(seedSheetDatabase(target, ""), /already exists/);

    const bdd = ouvrirBdd(target);
    const ctx = { bdd, horloge: () => Date.UTC(2026, 11, 4, 12), fuseau: "Europe/Brussels" } as unknown as Contexte;
    const maxbo = (bdd.prepare("SELECT id FROM joueurs WHERE pseudo = 'Maxbo'").get() as { id: number }).id;
    const rows = standings(ctx, 1, maxbo, "2026-09-01", "2026-12-03");
    const by = (field: "wins" | "miss") => Object.fromEntries(rows.filter((row) => row.pseudo !== "Fefe").map((row) => [row.pseudo, row[field]]));
    assert.deepEqual(by("wins"), { Maxbo: 26, Laplancha: 14, Furt: 13, Corbo: 17, Dourti: 27 }); // the Sheet's "# TOP 1"
    assert.deepEqual(by("miss"), { Maxbo: 1, Laplancha: 7, Furt: 5, Corbo: 18, Dourti: 0 }); // MISS/FAIL + not played
    bdd.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
