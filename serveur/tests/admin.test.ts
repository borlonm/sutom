import assert from "assert/strict";
import { after, before, describe, it } from "node:test";
import { DUREE_LIEN_REINITIALISATION_MS } from "../adminRoutes";
import { Client, demarrer, Environnement } from "./outils";

describe("tournament admin tools", () => {
  let env: Environnement;
  let admin: Client;
  let ami: Client;
  let autre: Client;
  let groupeId: number;
  let idAmi: number;
  let idAutre: number;

  before(async () => {
    env = await demarrer();
    admin = env.client();
    ami = env.client();
    autre = env.client();
    await admin.inscrire("Admin", "mot-de-passe-admin");
    idAmi = (await ami.inscrire("Ami", "ancien-mot-de-passe")).id;
    idAutre = (await autre.inscrire("Autre", "mot-de-passe-autre")).id;
    const groupe = (await admin.post("/api/groupes", { nom: "Les amis" })).corps.groupe;
    groupeId = groupe.id;
    await ami.post(`/api/invitations/${groupe.codeInvitation}`);
    await autre.post(`/api/invitations/${groupe.codeInvitation}`);
  });

  after(async () => {
    await env.fermer();
  });

  const membres = async () =>
    (await admin.get(`/api/groupes/${groupeId}`)).corps.groupe.membres.map((membre: { pseudo: string }) => membre.pseudo);

  it("lets only the admin create a password reset link, valid once and for 24 hours", async () => {
    assert.equal((await ami.post(`/api/groupes/${groupeId}/membres/${idAutre}/reinitialisation`)).statut, 403);

    const { code } = (await admin.post(`/api/groupes/${groupeId}/membres/${idAmi}/reinitialisation`)).corps;
    const visiteur = env.client();
    assert.equal((await visiteur.get(`/api/reinitialisations/${code}`)).corps.pseudo, "Ami");
    assert.equal((await visiteur.post(`/api/reinitialisations/${code}`, { motDePasse: "court" })).statut, 400);

    const reinitialisation = await visiteur.post(`/api/reinitialisations/${code}`, { motDePasse: "nouveau-mot-de-passe" });
    assert.equal(reinitialisation.statut, 200);
    assert.equal((await visiteur.get("/api/moi")).corps.joueur.pseudo, "Ami"); // logged in with the new password

    assert.equal((await visiteur.post(`/api/reinitialisations/${code}`, { motDePasse: "encore-un-autre" })).statut, 404); // used once
    assert.equal((await ami.get("/api/moi")).corps.joueur, null); // the old sessions are closed
    assert.equal((await env.client().post("/api/session", { pseudo: "Ami", motDePasse: "ancien-mot-de-passe" })).statut, 401);
    assert.equal((await ami.post("/api/session", { pseudo: "Ami", motDePasse: "nouveau-mot-de-passe" })).statut, 200);
  });

  it("expires a reset link after 24 hours", async () => {
    const { code } = (await admin.post(`/api/groupes/${groupeId}/membres/${idAutre}/reinitialisation`)).corps;
    env.avancer(DUREE_LIEN_REINITIALISATION_MS + 1);
    assert.equal((await env.client().get(`/api/reinitialisations/${code}`)).statut, 404);
  });

  it("hands over the admin role, and the old admin can then leave", async () => {
    assert.equal((await ami.post(`/api/groupes/${groupeId}/admin`, { joueurId: idAmi })).statut, 403);
    assert.equal((await admin.requete("DELETE", `/api/groupes/${groupeId}/membres/moi`, {})).statut, 409); // admin must hand over first

    assert.equal((await admin.post(`/api/groupes/${groupeId}/admin`, { joueurId: idAmi })).statut, 200);
    assert.equal((await ami.get(`/api/groupes/${groupeId}`)).corps.groupe.estAdmin, true);
    assert.equal((await admin.requete("DELETE", `/api/groupes/${groupeId}/membres/moi`, {})).statut, 200);
    assert.equal((await admin.get(`/api/groupes/${groupeId}`)).statut, 404);
  });

  it("lets the admin remove a member, not the other members", async () => {
    assert.equal((await autre.requete("DELETE", `/api/groupes/${groupeId}/membres/${idAmi}`, {})).statut, 403);
    assert.equal((await ami.requete("DELETE", `/api/groupes/${groupeId}/membres/${idAutre}`, {})).statut, 200);
    assert.equal((await autre.get(`/api/groupes/${groupeId}`)).statut, 404);
    const restants = (await ami.get(`/api/groupes/${groupeId}`)).corps.groupe.membres.map((m: { pseudo: string }) => m.pseudo);
    assert.deepEqual(restants, ["Ami"]);
    void membres;
  });

  it("deletes one's own account with the password, and a tournament where one is alone", async () => {
    assert.equal((await autre.requete("DELETE", "/api/moi", { motDePasse: "faux-mot-de-passe" })).statut, 401);
    assert.equal((await autre.requete("DELETE", "/api/moi", { motDePasse: "mot-de-passe-autre" })).statut, 200);
    assert.equal((await env.client().post("/api/session", { pseudo: "Autre", motDePasse: "mot-de-passe-autre" })).statut, 401);

    // Ami is admin and alone in the tournament: it goes with the account
    assert.equal((await ami.requete("DELETE", "/api/moi", { motDePasse: "nouveau-mot-de-passe" })).statut, 200);
    assert.equal((await admin.get("/api/groupes")).corps.groupes.length, 0);
  });

  it("refuses to delete the account of an admin whose tournament has other members", async () => {
    const chef = env.client();
    await chef.inscrire("Chef", "mot-de-passe-chef");
    const groupe = (await chef.post("/api/groupes", { nom: "Autre tournoi" })).corps.groupe;
    const membre = env.client();
    await membre.inscrire("Membre");
    await membre.post(`/api/invitations/${groupe.codeInvitation}`);
    assert.equal((await chef.requete("DELETE", "/api/moi", { motDePasse: "mot-de-passe-chef" })).statut, 409);
  });
});
