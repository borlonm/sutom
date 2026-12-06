import assert from "assert/strict";
import { after, before, describe, it } from "node:test";
import { numeroGrille } from "../dates";
import { Client, demarrer, DICTIONNAIRE, Environnement } from "./outils";

// Today is 2026-10-05: the archive offers 10-01 to 10-03 (CUISINES, CHAPEAUX, CAMPAGNE), never today or yesterday
const ARCHIVE = ["CUISINES", "CHAPEAUX", "CAMPAGNE"];

describe("practice and completion", () => {
  let env: Environnement;
  let joueur: Client;

  before(async () => {
    env = await demarrer();
    joueur = env.client();
    await joueur.inscrire("Joueur");
  });

  after(async () => {
    await env.fermer();
  });

  // Tries the archive words with the right length and first letter until one is found
  const resoudre = async (id: number, longueur: number, premiereLettre: string) => {
    for (const mot of ARCHIVE.filter((candidat) => candidat.length === longueur && candidat[0] === premiereLettre)) {
      const essai = await joueur.post(`/api/entrainements/${id}/essais`, { mot });
      if (essai.corps.trouve) return essai.corps.mot as string;
    }
    throw new Error("not found");
  };

  it("needs an account", async () => {
    assert.equal((await env.client().post("/api/entrainements", {})).statut, 401);
  });

  it("gives a random word of 6 to 10 letters, only its length and first letter", async () => {
    const partie = (await joueur.post("/api/entrainements", { source: "hasard" })).corps;
    assert.equal(partie.source, "hasard");
    assert.ok(partie.longueur >= 6 && partie.longueur <= 10);
    assert.equal(partie.mot, undefined);
    assert.ok(DICTIONNAIRE.some((mot) => mot.length === partie.longueur && mot[0] === partie.premiereLettre));
  });

  it("counts a past official grid found in practice toward the completion, not one given up", async () => {
    assert.deepEqual((await joueur.get("/api/completion")).corps.total, 3);

    const abandonnee = (await joueur.post("/api/entrainements", { source: "archive" })).corps;
    const revele = (await joueur.post(`/api/entrainements/${abandonnee.id}/abandon`)).corps.mot;
    assert.ok(ARCHIVE.includes(revele));
    assert.equal((await joueur.post(`/api/entrainements/${abandonnee.id}/essais`, { mot: revele })).statut, 409);
    assert.equal((await joueur.get("/api/completion")).corps.trouves, 0);

    const partie = (await joueur.post("/api/entrainements", { source: "archive" })).corps;
    assert.ok(partie.numero > 0);
    const mot = await resoudre(partie.id, partie.longueur, partie.premiereLettre);
    assert.ok(ARCHIVE.includes(mot));

    const completion = (await joueur.get("/api/completion")).corps;
    assert.equal(completion.trouves, 1);
    assert.equal(completion.pourcentage, 33.3);
  });

  it("never offers a grid already found, and says so when all are found", async () => {
    for (let i = 0; i < 2; i++) {
      const partie = (await joueur.post("/api/entrainements", { source: "archive" })).corps;
      await resoudre(partie.id, partie.longueur, partie.premiereLettre);
    }
    assert.equal((await joueur.get("/api/completion")).corps.trouves, 3);
    assert.equal((await joueur.post("/api/entrainements", { source: "archive" })).statut, 409);
  });

  it("keeps practice games private to their player", async () => {
    const autre = env.client();
    await autre.inscrire("Autre");
    const partie = (await joueur.post("/api/entrainements", { source: "hasard" })).corps;
    assert.equal((await autre.post(`/api/entrainements/${partie.id}/abandon`)).statut, 404);
  });
});

describe("statistics about the official words", () => {
  let env: Environnement;
  let joueur: Client;

  before(async () => {
    env = await demarrer();
    joueur = env.client();
    await joueur.inscrire("Lecteur");
  });

  after(async () => {
    await env.fermer();
  });

  it("counts the past words only, never today's or yesterday's", async () => {
    assert.equal((await env.client().get("/api/mots/statistiques")).statut, 401);
    const stats = (await joueur.get("/api/mots/statistiques")).corps;
    assert.equal(stats.total, 3); // 10-01 to 10-03
    assert.equal(stats.derniere, "2026-10-03");
    assert.deepEqual(stats.parLongueur, [{ valeur: 8, nb: 3 }]);
    assert.equal(stats.premieresLettres[0].valeur, "C");
    assert.ok(!JSON.stringify(stats).includes("CHATEAUX")); // today's word
  });

  it("finds the days a word came out", async () => {
    const recherche = (await joueur.get("/api/mots/recherche?mot=camp")).corps;
    assert.deepEqual(recherche.resultats, [{ date: "2026-10-03", numero: numeroGrille("2026-10-03"), mot: "CAMPAGNE" }]);
    assert.equal((await joueur.get("/api/mots/recherche?mot=chateaux")).corps.resultats.length, 0);
  });
});

describe("practice words and timer (#62)", () => {
  let env: Environnement;
  let joueur: Client;

  before(async () => {
    // RACONTERA is a conjugated form: in the dictionary, never in the practice list
    env = await demarrer({ motsEntrainement: ["RANGEMENT", "PASDANSLEDICO"] });
    joueur = env.client();
    await joueur.inscrire("Joueur");
  });

  after(async () => {
    await env.fermer();
  });

  it("draws a random word from the practice list only, and gives the server's time when it is found", async () => {
    const partie = (await joueur.post("/api/entrainements", { source: "hasard" })).corps;
    assert.deepEqual([partie.longueur, partie.premiereLettre], [9, "R"]);
    env.maintenant += 42_000;
    const essai = (await joueur.post(`/api/entrainements/${partie.id}/essais`, { mot: "RANGEMENT" })).corps;
    assert.equal(essai.trouve, true);
    assert.equal(essai.dureeMs, 42_000);
  });

  it("gives no time while the word is not found", async () => {
    const partie = (await joueur.post("/api/entrainements", { source: "hasard" })).corps;
    const essai = (await joueur.post(`/api/entrainements/${partie.id}/essais`, { mot: "RACONTERA" })).corps;
    assert.equal(essai.trouve, false);
    assert.equal(essai.dureeMs, undefined);
  });
});
