import assert from "assert/strict";
import Database from "better-sqlite3";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it } from "node:test";
import { dateLocale, decalerDate, estDateValide, numeroGrille } from "../dates";
import { analyserMot, nettoyerMot, StatutLettre, verifierProposition } from "../mots";
import { ouvrirBdd } from "../bdd";
import { creerSession, DUREE_SESSION_MS, joueurDepuisSession, purgerSessionsExpirees } from "../comptes";
import { MotIndisponible, MotsDuJour, SourceOfficielle } from "../motsDuJour";
import { backupDatabase } from "../backup";

const B = StatutLettre.BienPlace;
const M = StatutLettre.MalPlace;
const N = StatutLettre.NonTrouve;

describe("dates", () => {
  it("passe au jour suivant à minuit heure de Bruxelles, pas à minuit UTC", () => {
    assert.equal(dateLocale(Date.UTC(2026, 9, 4, 21, 59), "Europe/Brussels"), "2026-10-04"); // 23h59 heure d'été
    assert.equal(dateLocale(Date.UTC(2026, 9, 4, 22, 0), "Europe/Brussels"), "2026-10-05"); // minuit
    assert.equal(dateLocale(Date.UTC(2026, 11, 31, 23, 0), "Europe/Brussels"), "2027-01-01"); // heure d'hiver (UTC+1)
  });

  it("numérote les grilles comme le site officiel (#1698 le 01/09/2026)", () => {
    assert.equal(numeroGrille("2022-01-08"), 1);
    assert.equal(numeroGrille("2026-09-01"), 1698);
  });

  it("décale et valide les dates", () => {
    assert.equal(decalerDate("2026-03-01", -1), "2026-02-28");
    assert.equal(decalerDate("2026-12-31", 1), "2027-01-01");
    assert.equal(estDateValide("2026-02-30"), false);
    assert.equal(estDateValide("2026-10-05"), true);
    assert.equal(estDateValide("hier"), false);
  });
});

describe("mots", () => {
  it("nettoie accents, casse et espaces", () => {
    assert.equal(nettoyerMot(" château\n"), "CHATEAU");
  });

  it("analyse les lettres comme le jeu d'origine (lettres en double)", () => {
    assert.deepEqual(
      analyserMot("CHATEAUX", "CHAPEAUX").map((r) => r.statut),
      [B, B, B, N, B, B, B, B]
    );
    // Un seul E dans le mot : le premier E mal placé compte, le second non
    assert.deepEqual(
      analyserMot("CRAVATES", "CEEZZZZZ").map((r) => r.statut),
      [B, M, N, N, N, N, N, N]
    );
    // Le E bien placé passe avant le E mal placé situé plus tôt dans le mot
    assert.deepEqual(
      analyserMot("CLAVIERS", "CEZZZEZZ").map((r) => r.statut),
      [B, N, N, N, N, B, N, N]
    );
  });

  it("refuse les propositions invalides avec le même message que le jeu", () => {
    const dico = new Set(["CHATEAUX", "CHAPEAUX"]);
    assert.equal(verifierProposition("CHATEAUX", "CHAT", dico), "Le mot proposé est trop court.");
    assert.equal(verifierProposition("CHATEAUX", "BATEAUXX", dico), "Le mot proposé doit commencer par la même lettre que le mot recherché.");
    assert.equal(verifierProposition("CHATEAUX", "CHAT.AUX", dico), "Votre mot ne doit contenir que des lettres.");
    assert.equal(verifierProposition("CHATEAUX", "CXXXXXXX", dico), "Ce mot n'est pas dans notre dictionnaire.");
    assert.equal(verifierProposition("CHATEAUX", "CHAPEAUX", dico), null);
  });

  it("accepte toujours le mot à trouver, même absent du dictionnaire", () => {
    assert.equal(verifierProposition("CRAVATES", "CRAVATES", new Set()), null);
  });
});

describe("mot du jour", () => {
  it("lit le fichier du site officiel (Base64 de l'id de partie + date)", async () => {
    const urls: Array<string> = [];
    const source = new SourceOfficielle(async (url) => {
      urls.push(url);
      return { ok: true, text: async () => "Château\n" };
    });
    assert.equal(await source.recuperer("2026-10-05"), "CHATEAU");
    const attendu = Buffer.from("34ccc522-c264-4e51-b293-fd5bd60ef7aa-2026-10-05").toString("base64");
    assert.deepEqual(urls, [`https://sutom.nocle.fr/mots/${attendu}.txt`]);
  });

  it("signale un mot indisponible (fichier absent ou site injoignable)", async () => {
    await assert.rejects(new SourceOfficielle(async () => ({ ok: false, text: async () => "" })).recuperer("2026-10-05"), MotIndisponible);
    await assert.rejects(
      new SourceOfficielle(async () => {
        throw new Error("ECONNREFUSED");
      }).recuperer("2026-10-05"),
      MotIndisponible
    );
  });

  // Source that records every date it is asked for
  const sourceTest = (mots: { [date: string]: string }) => {
    const appels: Array<string> = [];
    return {
      appels,
      source: {
        nom: "test",
        recuperer: async (date: string) => {
          appels.push(date);
          if (!mots[date]) throw new MotIndisponible(`pas de mot pour ${date}`);
          return mots[date];
        },
      },
    };
  };

  it("serves visitors from the database only, never from the official site", async () => {
    const bdd = ouvrirBdd(":memory:");
    const { appels, source } = sourceTest({ "2026-10-05": "CHATEAUX" });
    const mots = new MotsDuJour(bdd, source, () => 0);
    await assert.rejects(mots.getMot("2026-10-05"), MotIndisponible);
    await assert.rejects(mots.getMot("1999-01-01"), MotIndisponible);
    assert.deepEqual(appels, []);

    await mots.synchroniser("2026-10-05");
    assert.equal(await mots.getMot("2026-10-05"), "CHATEAUX");
    bdd.close();
  });

  it("syncs yesterday, today and tomorrow, only what is missing", async () => {
    const bdd = ouvrirBdd(":memory:");
    const { appels, source } = sourceTest({ "2026-10-04": "RANGEMENT", "2026-10-05": "CHATEAUX" });
    const mots = new MotsDuJour(bdd, source, () => 0);

    const bilan = await mots.synchroniser("2026-10-05");
    assert.deepEqual(bilan.recuperes, ["2026-10-04", "2026-10-05"]);
    assert.deepEqual(bilan.echecs.map((echec) => echec.date), ["2026-10-06"]); // tomorrow not published yet

    appels.length = 0;
    await mots.synchroniser("2026-10-05");
    assert.deepEqual(appels, ["2026-10-06"]); // stored words are never fetched again
    bdd.close();
  });

  it("never fetches a date before the first grid", async () => {
    const bdd = ouvrirBdd(":memory:");
    const { appels, source } = sourceTest({ "2022-01-08": "CHATEAUX" });
    const mots = new MotsDuJour(bdd, source, () => 0);
    await mots.synchroniser("2022-01-08");
    await mots.importer("1999-01-01", "2022-01-08", 0, async () => undefined);
    assert.equal(appels.includes("2022-01-07"), false);
    assert.equal(appels.some((date) => date < "2022-01-08"), false);
    bdd.close();
  });

  it("refuses a malformed word from the source", async () => {
    const bdd = ouvrirBdd(":memory:");
    const mots = new MotsDuJour(bdd, { nom: "test", recuperer: async () => "<html>" }, () => 0);
    const bilan = await mots.synchroniser("2026-10-05");
    assert.equal(bilan.recuperes.length, 0);
    await assert.rejects(mots.getMot("2026-10-05"), MotIndisponible);
    bdd.close();
  });

  it("imports past words one by one with a pause, skipping stored ones", async () => {
    const bdd = ouvrirBdd(":memory:");
    const { appels, source } = sourceTest({ "2026-10-01": "CUISINES", "2026-10-02": "CHAPEAUX", "2026-10-03": "CAMPAGNE" });
    const mots = new MotsDuJour(bdd, source, () => 0);
    await mots.importer("2026-10-02", "2026-10-02", 0, async () => undefined);

    const pauses: Array<number> = [];
    appels.length = 0;
    const bilan = await mots.importer("2026-10-01", "2026-10-03", 1000, async (ms) => {
      pauses.push(ms);
    });
    assert.deepEqual(appels, ["2026-10-01", "2026-10-03"]);
    assert.deepEqual(bilan.dejaPresents, ["2026-10-02"]);
    assert.deepEqual(pauses, [1000]); // a pause between two fetches, none before the first
    assert.equal(await mots.getMot("2026-10-03"), "CAMPAGNE");
    bdd.close();
  });
});

describe("sessions", () => {
  it("purges expired sessions only", () => {
    const bdd = ouvrirBdd(":memory:");
    bdd.prepare("INSERT INTO joueurs (id, pseudo, hash_mot_de_passe, couleur, cree_le) VALUES (1, 'Maxbo', 'x', '#000000', 0)").run();
    const expiree = creerSession(bdd, 1, 0);
    const valide = creerSession(bdd, 1, DUREE_SESSION_MS);
    assert.equal(purgerSessionsExpirees(bdd, DUREE_SESSION_MS + 1), 1);
    assert.equal(joueurDepuisSession(bdd, expiree, DUREE_SESSION_MS + 1), undefined);
    assert.equal(joueurDepuisSession(bdd, valide, DUREE_SESSION_MS + 1)?.pseudo, "Maxbo");
    bdd.close();
  });
});

describe("backup", () => {
  it("also copies what is still in the WAL, while the database is open", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutom-backup-"));
    const db = ouvrirBdd(path.join(dir, "sutom.db"));
    try {
      db.prepare("INSERT INTO mots_du_jour (date, mot, source, recupere_le) VALUES (?, ?, ?, ?)").run("2026-10-05", "CHATEAUX", "test", 0);
      await backupDatabase(path.join(dir, "sutom.db"), path.join(dir, "backups", "copy.db"));

      const copy = new Database(path.join(dir, "backups", "copy.db"), { readonly: true });
      assert.equal(copy.prepare("SELECT mot FROM mots_du_jour WHERE date = ?").pluck().get("2026-10-05"), "CHATEAUX");
      copy.close();
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a database that does not exist", async () => {
    await assert.rejects(backupDatabase(path.join(os.tmpdir(), "missing-sutom.db"), path.join(os.tmpdir(), "copy-sutom.db")), /not found/);
  });
});
