import assert from "assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, demarrer, Environnement } from "./outils";

// Calendar of a tournament's results (#70)
describe("days played in a tournament", () => {
  let env: Environnement;
  let admin: Client;
  let ami: Client;
  let curieux: Client;
  let groupeId: number;
  let couleurAmi: string;

  const trouver = async (client: Client, date: string, mot: string, secondes: number) => {
    await client.post(`/api/parties/${date}/commencer`);
    env.avancer(secondes * 1000);
    await client.post(`/api/parties/${date}/essais`, { mot });
  };

  before(async () => {
    env = await demarrer();
    admin = env.client();
    ami = env.client();
    curieux = env.client();
    await admin.inscrire("Dourti");
    couleurAmi = (await ami.inscrire("Laplanche")).couleur;
    await curieux.inscrire("Curieux");
    const groupe = (await admin.post("/api/groupes", { nom: "Calendrier" })).corps.groupe;
    groupeId = groupe.id;
    await ami.post(`/api/invitations/${groupe.codeInvitation}`);
    await curieux.post(`/api/invitations/${groupe.codeInvitation}`);
    // 5 October: Laplanche wins in 20 s, Dourti takes 50 s, Curieux has not played
    await trouver(ami, "aujourdhui", "CHATEAUX", 20);
    await trouver(admin, "aujourdhui", "CHATEAUX", 50);
  });

  after(async () => {
    await env.fermer();
  });

  it("lists the days played in the current month with the winner's colour", async () => {
    const reponse = await admin.get(`/api/groupes/${groupeId}/jours`);
    assert.equal(reponse.statut, 200);
    assert.equal(reponse.corps.mois, "2026-10");
    assert.equal(reponse.corps.aujourdhui, "2026-10-05");
    assert.equal(reponse.corps.premiere, "2022-01-08");
    assert.deepEqual(reponse.corps.jours, [{ date: "2026-10-05", gagnants: [couleurAmi] }]);
  });

  it("names no winner of a day still playable to a player who has not found the word", async () => {
    const reponse = await curieux.get(`/api/groupes/${groupeId}/jours`);
    assert.deepEqual(reponse.corps.jours, [{ date: "2026-10-05", gagnants: [] }]);
  });

  it("names the winner to everyone once the day is no longer playable", async () => {
    env.avancer(2 * 24 * 3600 * 1000);
    const reponse = await curieux.get(`/api/groupes/${groupeId}/jours`);
    assert.equal(reponse.corps.aujourdhui, "2026-10-07");
    assert.deepEqual(reponse.corps.jours, [{ date: "2026-10-05", gagnants: [couleurAmi] }]);
  });

  it("gives another month, and refuses an invalid one or a stranger", async () => {
    const septembre = await admin.get(`/api/groupes/${groupeId}/jours?mois=2026-09`);
    assert.equal(septembre.corps.mois, "2026-09");
    assert.deepEqual(septembre.corps.jours, []);
    assert.equal((await admin.get(`/api/groupes/${groupeId}/jours?mois=2026-13`)).statut, 400);
    const etranger = env.client();
    await etranger.inscrire("Etranger");
    assert.equal((await etranger.get(`/api/groupes/${groupeId}/jours`)).statut, 404);
  });
});
