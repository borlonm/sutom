import { ouvrirBdd } from "./bdd";
import { estDateValide } from "./dates";
import { MotsDuJour, PAUSE_IMPORT_MS, SourceOfficielle } from "./motsDuJour";

// Manual import of past words from the official site into the database, one word per second.
// Never reachable from the site: run by hand on the Pi, e.g. for the dates of the Google Sheet history:
//   docker compose exec sutom node dist/serveur/importWords.js 2026-09-01 2026-12-01
// Words already stored are skipped, so it can be run again safely.
const [debut, fin] = process.argv.slice(2);
if (!debut || !fin || !estDateValide(debut) || !estDateValide(fin) || debut > fin) {
  console.error("Usage: node dist/serveur/importWords.js <first date YYYY-MM-DD> <last date YYYY-MM-DD>");
  process.exit(2);
}

const bdd = ouvrirBdd(process.env.SUTOM_BDD ?? "data/sutom.db");
const mots = new MotsDuJour(bdd, new SourceOfficielle(), () => Date.now());
console.log(`Import from ${debut} to ${fin}, one word every ${PAUSE_IMPORT_MS / 1000} s...`);

mots.importer(debut, fin).then(
  (bilan) => {
    bdd.close();
    console.log(`Imported: ${bilan.recuperes.length}, already stored: ${bilan.dejaPresents.length}, failed: ${bilan.echecs.length}`);
    for (const echec of bilan.echecs) console.log(`  ${echec.date}: ${echec.raison}`);
    process.exit(bilan.echecs.length > 0 ? 1 : 0);
  },
  (erreur) => {
    bdd.close();
    console.error(erreur);
    process.exit(1);
  }
);
