import fs from "fs";
import http from "http";
import { creerApp } from "./app";
import { purgerSessionsExpirees } from "./comptes";
import { ouvrirBdd } from "./bdd";
import { dateLocale, FUSEAU_PAR_DEFAUT } from "./dates";
import { chargerDictionnaire } from "./mots";
import { MotsDuJour, SourceLocale, SourceMot, SourceOfficielle } from "./motsDuJour";
import { DEFAULT_LIMITS } from "./rateLimit";

// Configuration par variables d'environnement :
//   SUTOM_PORT          port d'écoute (4200)
//   SUTOM_BDD           fichier SQLite (data/sutom.db)
//   SUTOM_SOURCE_MOT    "officiel" (sutom.nocle.fr) ou "locale" (mot au hasard) ; officiel par défaut en production
//   SUTOM_FUSEAU        fuseau du jeu (Europe/Brussels)
//   SUTOM_COOKIE_SECURISE=1  cookie de session réservé au HTTPS (à activer derrière Tailscale Funnel)
//   SUTOM_CLIENT_IP_HEADER   header with the visitor's IP behind a proxy (e.g. x-forwarded-for), for per-IP limits
const port = parseInt(String(process.env.SUTOM_PORT), 10) || 4200;
const cheminBdd = process.env.SUTOM_BDD ?? "data/sutom.db";
const nomSource = process.env.SUTOM_SOURCE_MOT ?? (process.env.NODE_ENV === "production" ? "officiel" : "locale");

const dictionnaire = chargerDictionnaire("data/motsNettoyes.txt");
const source: SourceMot = nomSource === "officiel" ? new SourceOfficielle() : new SourceLocale(dictionnaire);
const bdd = ouvrirBdd(cheminBdd);
const horloge = () => Date.now();
const fuseau = process.env.SUTOM_FUSEAU ?? FUSEAU_PAR_DEFAUT;
const motsDuJour = new MotsDuJour(bdd, source, horloge);

const app = creerApp({
  bdd,
  motsDuJour,
  dictionnaire: new Set(dictionnaire),
  motsEntrainement: fs.existsSync("data/motsEntrainement.txt") ? new Set(chargerDictionnaire("data/motsEntrainement.txt")) : undefined,
  horloge,
  fuseau,
  cookieSecurise: process.env.SUTOM_COOKIE_SECURISE === "1",
  limites: DEFAULT_LIMITS,
  inscriptionSurInvitation: true,
  enteteIpClient: process.env.SUTOM_CLIENT_IP_HEADER || undefined,
});

const purger = () => {
  const nb = purgerSessionsExpirees(bdd, horloge());
  if (nb > 0) console.log(`${nb} session(s) expirée(s) supprimée(s)`);
};
purger();
setInterval(purger, 24 * 3600 * 1000).unref();

// The only place the site fetches words from the official site (visitors never trigger it).
// Normally one request a day: tomorrow's word, as soon as it is published.
const synchroniserMots = async () => {
  const aujourdhui = dateLocale(horloge(), fuseau);
  const bilan = await motsDuJour.synchroniser(aujourdhui);
  for (const date of bilan.recuperes) console.log(`Mot du ${date} récupéré (source ${source.nom})`);
  // Tomorrow's word is often not published yet: only yesterday's and today's are worth a warning
  for (const echec of bilan.echecs) if (echec.date <= aujourdhui) console.warn(`Mot du ${echec.date} indisponible : ${echec.raison}`);
};
synchroniserMots().catch((erreur) => console.error(erreur));
setInterval(() => synchroniserMots().catch((erreur) => console.error(erreur)), 60 * 60 * 1000).unref(); // hourly: tomorrow's word is always in time

const serveur = http.createServer(app).listen(port, () => {
  console.log(`Jeu démarré : http://localhost:${port} (mot du jour : source ${source.nom}, base ${cheminBdd})`);
});

// Clean shutdown (docker stop, update): in a container node is PID 1 and ignores SIGTERM without this handler
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    serveur.close();
    serveur.closeAllConnections();
    bdd.close();
    process.exit(0);
  });
}
