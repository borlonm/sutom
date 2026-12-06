"use strict";
/**
 * Builds data/motsEntrainement.txt, the words practice draws from (#62): words SUTOM could pick as a daily word.
 * The official list is private, so it is approximated from Lexique 3.83 (http://www.lexique.org, CC BY-SA 4.0):
 *   - base forms of nouns, adjectives, adverbs and verbs (infinitive), any frequency;
 *   - feminine singular nouns and adjectives (ACTRICE, AMUSANTE), interjections and prepositions (SAPRISTI, MALGRE);
 *   - plural nouns that are not rare (CADEAUX, BAGAGES: film or book frequency >= 1 per million);
 *   - 6 to 10 letters, accents removed, and present in data/motsNettoyes.txt (so they can be typed);
 *   - plus every past official word, when an archive database is given.
 *
 * Usage (the Lexique file is not in the repo, download Lexique383.tsv from lexique.org first):
 *   node utils/buildPracticeWords.js <Lexique383.tsv> [data/mots-officiels.db]
 */
const fs = require("fs");
const path = require("path");

const [lexiquePath, archivePath] = process.argv.slice(2);
if (!lexiquePath) {
  console.error("Usage: node utils/buildPracticeWords.js <Lexique383.tsv> [archive database]");
  process.exit(2);
}

const normalise = (word) =>
  word
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .toUpperCase();

const dictionary = new Set(
  fs
    .readFileSync("data/motsNettoyes.txt", "utf8")
    .split(/\r?\n/)
    .map((word) => word.trim().toUpperCase())
);
const accepted = (word) => /^[A-Z]{6,10}$/.test(word) && dictionary.has(word);

const BASE = new Set(["NOM", "ADJ", "ADV", "VER"]);
const EXTRA = new Set(["ONO", "PRE", "ADJ:num", "ADJ:ind"]);
const words = new Set();
const lines = fs.readFileSync(lexiquePath, "utf8").split(/\r?\n/);
const header = lines[0].split("\t");
const column = (name) => header.indexOf(name);
const [ORTHO, LEMME, CGRAM, NOMBRE, FREQFILMS, FREQLIVRES] = ["ortho", "lemme", "cgram", "nombre", "freqfilms2", "freqlivres"].map(column);

for (const line of lines.slice(1)) {
  if (!line) continue;
  const cells = line.split("\t");
  const cgram = cells[CGRAM];
  const isLemma = cells[ORTHO] === cells[LEMME];
  const frequency = Math.max(Number(cells[FREQFILMS]) || 0, Number(cells[FREQLIVRES]) || 0);
  const keep =
    (BASE.has(cgram) && isLemma) ||
    EXTRA.has(cgram) ||
    ((cgram === "NOM" || cgram === "ADJ") && cells[NOMBRE] !== "p") ||
    (cgram === "NOM" && cells[NOMBRE] === "p" && frequency >= 1);
  if (!keep) continue;
  const word = normalise(cells[ORTHO]);
  if (accepted(word)) words.add(word);
}
const fromLexique = words.size;

let official = 0;
if (archivePath) {
  const Database = require(path.resolve("node_modules/better-sqlite3"));
  for (const { mot } of new Database(archivePath, { readonly: true }).prepare("SELECT mot FROM mots_du_jour").all()) {
    const word = mot.toUpperCase();
    if (accepted(word) && !words.has(word)) {
      words.add(word);
      official++;
    }
  }
}

const target = "data/motsEntrainement.txt";
fs.writeFileSync(
  target,
  "# Practice words (#62), built by utils/buildPracticeWords.js from Lexique 3.83 (http://www.lexique.org, New, Pallier et al., CC BY-SA 4.0)\n" +
    "# and the past official SUTOM words. This list is shared under the same CC BY-SA 4.0 licence.\n" +
    [...words].sort().join("\n") +
    "\n"
);
console.log(`${target}: ${words.size} words (${fromLexique} from Lexique, ${official} past official words added).`);
