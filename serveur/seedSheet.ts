import crypto from "crypto";
import fs from "fs";
import path from "path";
import { hasherMotDePasse } from "./comptes";
import { ouvrirBdd } from "./bdd";
import { readSheet, sheetTime } from "./sheetFixtures";

// Local development only (#21): builds a NEW database holding the Google Sheet history, to try the site with real data.
//   npm run seed:sheet -- data/sheet-dev.db [--words data/mots-officiels.db]
//   then: SUTOM_BDD=data/sheet-dev.db npm start
// - one account per Sheet player, all with the same generated password, written to <database>.accounts.txt;
// - one tournament, "Tournoi du Sheet", administered by Maxbo; each player joins when they first appear in the Sheet;
// - one season per Sheet tab (4 months, fixed handicaps left at 0: the Sheet's handicaps are not in the export);
// - one game per time (start 10:00 UTC, end = start + time), a started game without end for a MISS, nothing for "-";
// - the official words copied from the archive database, when there is one (default data/mots-officiels.db).
// It never touches an existing file, and refuses to run in production.

const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const COLOURS = ["#e63946", "#457b9d", "#2a9d8f", "#f4a261", "#9b5de5", "#ffb703", "#06d6a0", "#ef476f"];
const SEASON_MONTHS = 4;

function usage(message: string): never {
  console.error(message);
  console.error("Usage: node dist/serveur/seedSheet.js <new database file> [--words <archive database>]");
  process.exit(2);
}

// "2026-09" → "Septembre – décembre 2026"
function seasonName(start: string): string {
  const [year, month] = start.split("-").map(Number);
  const last = (month - 1 + SEASON_MONTHS - 1) % 12;
  const lastYear = year + Math.floor((month - 1 + SEASON_MONTHS - 1) / 12);
  const first = MONTHS[month - 1];
  return `${first[0].toUpperCase()}${first.slice(1)} – ${MONTHS[last]} ${lastYear}`;
}

export interface SeedResult {
  players: number;
  seasons: number;
  games: number;
  words: number;
  accountsFile: string;
}

// Creates `target` (which must not exist yet) from the Sheet fixtures; `words`: archive database to copy the official words from, if it exists
export async function seedSheetDatabase(target: string, words: string): Promise<SeedResult> {
  if (fs.existsSync(target)) throw new Error(`Refused: ${target} already exists. The seed only creates a new database.`);
  const seasons = readSheet();
  const password = crypto.randomBytes(9).toString("base64url");
  const hash = await hasherMotDePasse(password);
  const now = Date.now();
  const bdd = ouvrirBdd(target);

  const playerIds = new Map<string, number>();
  let groupId = 0;
  let games = 0;
  bdd.transaction(() => {
    // Players and when they joined: the start of the first season they appear in
    const joined = new Map<string, string>();
    for (const season of seasons) for (const player of season.players) if (!joined.has(player)) joined.set(player, `${season.name}-01`);
    [...joined.keys()].forEach((player, index) => {
      const { lastInsertRowid } = bdd
        .prepare("INSERT INTO joueurs (pseudo, hash_mot_de_passe, couleur, cree_le) VALUES (?, ?, ?, ?)")
        .run(player, hash, COLOURS[index % COLOURS.length], now);
      playerIds.set(player, Number(lastInsertRowid));
    });

    const admin = playerIds.get("Maxbo") ?? (playerIds.values().next().value as number);
    groupId = Number(
      bdd
        .prepare("INSERT INTO groupes (nom, code_invitation, admin_id, cree_le) VALUES (?, ?, ?, ?)")
        .run("Tournoi du Sheet", crypto.randomBytes(6).toString("hex"), admin, now).lastInsertRowid
    );
    for (const [player, date] of joined) {
      bdd.prepare("INSERT INTO membres (groupe_id, joueur_id, rejoint_le) VALUES (?, ?, ?)").run(groupId, playerIds.get(player), Date.parse(`${date}T12:00:00Z`));
    }

    for (const season of seasons) {
      bdd
        .prepare("INSERT INTO saisons (groupe_id, nom, debut, duree_mois, mode_handicap, cree_le) VALUES (?, ?, ?, ?, 'fixe', ?)")
        .run(groupId, seasonName(season.name), `${season.name}-01`, SEASON_MONTHS, now);
      for (const day of season.days) {
        const start = Date.parse(`${day.date}T10:00:00Z`);
        day.cells.forEach((cell, index) => {
          if (cell === "-") return;
          const time = sheetTime(cell);
          bdd
            .prepare("INSERT INTO parties (joueur_id, date, debut, fin) VALUES (?, ?, ?, ?)")
            .run(playerIds.get(season.players[index]), day.date, start, time === null ? null : start + time);
          games++;
        });
      }
    }
  })();

  let wordCount = 0;
  if (fs.existsSync(words)) {
    bdd.prepare("ATTACH DATABASE ? AS archive").run(path.resolve(words));
    wordCount = bdd.prepare("INSERT OR IGNORE INTO mots_du_jour (date, mot, source, recupere_le) SELECT date, mot, source, recupere_le FROM archive.mots_du_jour").run().changes;
    bdd.exec("DETACH DATABASE archive");
  }
  bdd.close();

  const accounts = `${target}.accounts.txt`;
  fs.writeFileSync(
    accounts,
    `Local development accounts of ${target} (Google Sheet seed, #21). Never use them anywhere else.\n` +
      `Password of every account: ${password}\n` +
      [...playerIds.keys()].map((player) => `- ${player}`).join("\n") +
      "\n"
  );

  return { players: playerIds.size, seasons: seasons.length, games, words: wordCount, accountsFile: accounts };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const target = args[0];
  if (!target || target.startsWith("--")) usage("Missing the database file to create.");
  const wordsIndex = args.indexOf("--words");
  const words = wordsIndex >= 0 ? args[wordsIndex + 1] : "data/mots-officiels.db";
  if (wordsIndex >= 0 && !words) usage("--words needs a file.");
  if (process.env.NODE_ENV === "production") usage("Refused: development data only, never in production.");
  if (fs.existsSync(target)) usage(`Refused: ${target} already exists. The seed only creates a new database.`);

  const result = await seedSheetDatabase(target, words);
  console.log(`Created ${target}: ${result.players} players, 1 tournament, ${result.seasons} seasons, ${result.games} games, ${result.words} official words.`);
  console.log(`Accounts and password: ${result.accountsFile}`);
  if (result.words === 0) console.log(`No official words copied (${words} not found): the word history will show no words.`);
}

if (require.main === module) {
  main().catch((erreur) => {
    console.error(erreur);
    process.exit(1);
  });
}
