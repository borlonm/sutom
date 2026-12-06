import assert from "assert/strict";
import { after, before, describe, it } from "node:test";
import { addMonths, dailyPoints, floatingHandicap } from "../scoring";
import { Client, demarrer, Environnement } from "./outils";

const SECONDE = 1000;

describe("points of the day", () => {
  it("ranks to the second, ties share the rank, the last of all members gets 0", () => {
    const times = new Map([
      [1, 10_000],
      [2, 20_100],
      [3, 20_900], // same second as player 2
      [4, 30_000],
    ]);
    const points = dailyPoints([1, 2, 3, 4, 5], times, () => 0);
    assert.deepEqual(
      [1, 2, 3, 4, 5].map((id) => [points.get(id)?.rank, points.get(id)?.points]),
      [
        [1, 1],
        [2, 0.75],
        [2, 0.75],
        [4, 0.25],
        [null, 0], // MISS
      ]
    );
  });

  it("counts all members, not only those who found the word", () => {
    const points = dailyPoints([1, 2, 3, 4, 5], new Map([[1, 1000], [2, 5000], [3, 9000]]), () => 0);
    assert.deepEqual([1, 2, 3].map((id) => points.get(id)?.points), [1, 0.75, 0.5]);
  });

  it("adds the handicap and keeps the result between 0 and 1, never for a MISS", () => {
    const points = dailyPoints([1, 2, 3], new Map([[1, 1000], [2, 5000]]), (id) => (id === 1 ? 0.1 : id === 2 ? 0.3 : 0.5));
    assert.equal(points.get(1)?.points, 1);
    assert.equal(points.get(2)?.points, 0.8);
    assert.equal(points.get(3)?.points, 0);
    assert.equal(points.get(3)?.handicap, 0);
    assert.equal(points.get(3)?.playerHandicap, 0.5); // still shown in the ranking
  });

  it("gives 1 point to a lone player", () => {
    assert.equal(dailyPoints([7], new Map([[7, 1000]]), () => 0).get(7)?.points, 1);
  });
});

describe("floating handicap", () => {
  it("is 0 without history, negative for a winner, positive for a loser, capped at 0.2", () => {
    assert.equal(floatingHandicap([]), 0);
    assert.equal(floatingHandicap([{ playerBase: 1, groupAverage: 0.8 }]), -0.1);
    assert.equal(floatingHandicap([{ playerBase: 0, groupAverage: 0.9 }]), 0.2);
  });

  it("only looks at the last 10 days played", () => {
    const old = Array(20).fill({ playerBase: 0, groupAverage: 1 });
    const recent = Array(10).fill({ playerBase: 0.5, groupAverage: 0.5 });
    assert.equal(floatingHandicap([...old, ...recent]), 0);
  });
});

describe("season dates", () => {
  it("adds calendar months, the end date being excluded", () => {
    assert.equal(addMonths("2027-01-01", 4), "2027-05-01");
    assert.equal(addMonths("2026-09-01", 4), "2027-01-01");
    assert.equal(addMonths("2026-10-31", 4), "2027-02-28");
  });
});

describe("tournament API: seasons, handicaps, rankings", () => {
  let env: Environnement;
  let admin: Client;
  let ami: Client;
  let groupeId: number;
  let idAdmin: number;
  let idAmi: number;

  // Plays today's grid (CHATEAUX on 2026-10-05) in `secondes` seconds
  const jouer = async (client: Client, secondes: number) => {
    await client.post("/api/parties/aujourdhui/commencer");
    env.avancer(secondes * SECONDE);
    const essai = await client.post("/api/parties/aujourdhui/essais", { mot: "CHATEAUX" });
    assert.equal(essai.corps.trouve, true);
  };

  before(async () => {
    env = await demarrer();
    admin = env.client();
    ami = env.client();
    idAdmin = (await admin.inscrire("Admin")).id;
    idAmi = (await ami.inscrire("Ami")).id;
    const groupe = (await admin.post("/api/groupes", { nom: "Les amis" })).corps.groupe;
    groupeId = groupe.id;
    await ami.post(`/api/invitations/${groupe.codeInvitation}`);
  });

  after(async () => {
    await env.fermer();
  });

  it("only lets the admin create a season, and refuses overlapping dates", async () => {
    assert.equal((await ami.post(`/api/groupes/${groupeId}/saisons`, { debut: "2026-10-01" })).statut, 403);

    const creation = await admin.post(`/api/groupes/${groupeId}/saisons`, { debut: "2026-10-01", dureeMois: 4, modeHandicap: "fixe" });
    assert.equal(creation.statut, 201);
    assert.equal(creation.corps.saison.fin, "2027-01-31");
    assert.equal(creation.corps.saison.enCours, true);

    assert.equal((await admin.post(`/api/groupes/${groupeId}/saisons`, { debut: "2026-12-01" })).statut, 409);
  });

  it("locks the dates of a started season, but not its name", async () => {
    const saison = (await admin.get(`/api/groupes/${groupeId}/saisons`)).corps.saisons[0];
    assert.equal((await admin.requete("PATCH", `/api/groupes/${groupeId}/saisons/${saison.id}`, { dureeMois: 2 })).statut, 409);
    const renommage = await admin.requete("PATCH", `/api/groupes/${groupeId}/saisons/${saison.id}`, { nom: "Automne" });
    assert.equal(renommage.corps.saison.nom, "Automne");
  });

  it("ranks the day and gives points in the results and the ranking", async () => {
    await jouer(admin, 30);
    await jouer(ami, 60);

    const resultats = (await admin.get(`/api/groupes/${groupeId}/resultats/aujourdhui`)).corps;
    const points = (id: number) => resultats.joueurs.find((joueur: { id: number }) => joueur.id === id);
    assert.deepEqual([points(idAdmin).rang, points(idAdmin).points], [1, 1]);
    assert.deepEqual([points(idAmi).rang, points(idAmi).points], [2, 0]);

    const classement = (await admin.get(`/api/groupes/${groupeId}/classement`)).corps;
    assert.equal(classement.periode.saison.nom, "Automne");
    assert.deepEqual(
      classement.lignes.map((ligne: { pseudo: string; points: number; wins: number }) => [ligne.pseudo, ligne.points, ligne.wins]),
      [
        ["Admin", 1, 1],
        ["Ami", 0, 0],
      ]
    );
    // #4: one average per round, over the days of the season (a MISS or a day not played counts 0)
    assert.equal(classement.lignes[0].averagePerDay, 1);
    assert.ok(!("averagePerPlayedDay" in classement.lignes[0]));
  });

  it("recalculates the whole season when the admin changes a fixed handicap", async () => {
    const saison = (await admin.get(`/api/groupes/${groupeId}/saisons`)).corps.saisons[0];
    assert.equal((await ami.requete("PUT", `/api/groupes/${groupeId}/saisons/${saison.id}/handicaps`, { handicaps: { [idAmi]: 0.5 } })).statut, 403);
    assert.equal((await admin.requete("PUT", `/api/groupes/${groupeId}/saisons/${saison.id}/handicaps`, { handicaps: { [idAmi]: 2 } })).statut, 400);
    assert.equal((await admin.requete("PUT", `/api/groupes/${groupeId}/saisons/${saison.id}/handicaps`, { handicaps: { [idAmi]: 0.3 } })).statut, 200);

    const lignes = (await admin.get(`/api/groupes/${groupeId}/classement`)).corps.lignes;
    const ligneAmi = lignes.find((ligne: { id: number }) => ligne.id === idAmi);
    assert.equal(ligneAmi.points, 0.3);
    assert.equal(ligneAmi.handicap, 0.3);
  });

  it("hides today from the ranking of a member who has not found the word yet", async () => {
    const curieux = env.client();
    await curieux.inscrire("Curieux");
    const code = (await admin.get(`/api/groupes/${groupeId}`)).corps.groupe.codeInvitation;
    await curieux.post(`/api/invitations/${code}`);
    const lignes = (await curieux.get(`/api/groupes/${groupeId}/classement`)).corps.lignes;
    assert.ok(lignes.every((ligne: { points: number }) => ligne.points === 0));
  });

  it("shows the all-time ranking", async () => {
    const tout = (await admin.get(`/api/groupes/${groupeId}/classement?periode=tout`)).corps;
    assert.equal(tout.periode.type, "tout");
    assert.equal(tout.lignes[0].pseudo, "Admin");
    assert.equal(tout.lignes[0].seasonsWon, 0);
  });

  it("chains seasons: when one ends, the next one starts with the same settings", async () => {
    const autre = env.client();
    await autre.inscrire("Organisateur");
    const groupe = (await autre.post("/api/groupes", { nom: "Mensuel" })).corps.groupe;
    await autre.post(`/api/groupes/${groupe.id}/saisons`, { debut: "2026-06-01", dureeMois: 1, modeHandicap: "flottant" });
    const saisons = (await autre.get(`/api/groupes/${groupe.id}/saisons`)).corps.saisons;
    assert.deepEqual(
      saisons.map((saison: { debut: string; modeHandicap: string }) => saison.debut),
      ["2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01"]
    );
    assert.equal(saisons[4].enCours, true);
    assert.equal(saisons[4].modeHandicap, "flottant");
    assert.equal(saisons[4].nom, "Saison 5");
  });

  it("shows the current season on the profile", async () => {
    const profil = (await ami.get(`/api/joueurs/${idAmi}`)).corps.profil;
    const tournoi = profil.tournois.find((t: { groupeId: number }) => t.groupeId === groupeId);
    assert.equal(tournoi.saison.nom, "Automne");
    assert.equal(tournoi.rang, 2);
    assert.equal(tournoi.handicap, 0.3);
  });

  it("gives the home page everything in one request: today's grid, stats, tournaments and the day's comparison", async () => {
    assert.equal((await env.client().get("/api/accueil")).corps.joueur, null);

    const accueil = (await admin.get("/api/accueil")).corps;
    assert.equal(accueil.aujourdhui.statut, "trouve");
    assert.equal(accueil.veille.statut, "a-jouer");
    assert.equal(accueil.stats.nbTrouvees, 1);
    assert.equal(accueil.stats.serieActuelle, 1);
    const tournoi = accueil.tournois.find((t: { id: number }) => t.id === groupeId);
    assert.equal(tournoi.rang, 1);
    assert.equal(tournoi.podium[0].pseudo, "Admin");
    assert.equal(tournoi.jour.nbTrouves, 2);
    assert.equal(tournoi.jour.resultats.joueurs.length, 3);

    // Before finding the word: only how many found it, no times
    const curieux = env.client();
    await curieux.inscrire("Curieux2");
    const code = (await admin.get(`/api/groupes/${groupeId}`)).corps.groupe.codeInvitation;
    await curieux.post(`/api/invitations/${code}`);
    const vue = (await curieux.get("/api/accueil")).corps.tournois[0];
    assert.equal(vue.jour.nbTrouves, 2);
    assert.equal(vue.jour.resultats, null);
  });

  it("names who pays the apéro: the last of the current season", async () => {
    const tournoi = (await admin.get("/api/accueil")).corps.tournois.find((t: { id: number }) => t.id === groupeId);
    const classement = (await admin.get(`/api/groupes/${groupeId}/classement`)).corps.lignes;
    assert.equal(tournoi.apero.pseudo, classement[classement.length - 1].pseudo);
    assert.equal(tournoi.finDeSaison, null); // no season ended in the last 14 days
  });

  it("gives the cumulative points day by day for the chart", async () => {
    const courbe = (await admin.get(`/api/groupes/${groupeId}/courbe`)).corps;
    // Yesterday (10-04) is still playable and the admin has not found it: hidden, like in the ranking
    assert.deepEqual(courbe.dates, ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-05"]);
    const serieAdmin = courbe.series.find((serie: { joueur: { pseudo: string } }) => serie.joueur.pseudo === "Admin");
    assert.deepEqual(serieAdmin.cumul, [0, 0, 0, 1]);
  });
});
