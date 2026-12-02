import assert from "assert/strict";
import { after, before, describe, it } from "node:test";
import { clientIp, FAILED_LOGIN_WINDOW_MS, MINUTE_MS, RateLimiter, SIGN_UP_WINDOW_MS } from "../rateLimit";
import { demarrer, Environnement } from "./outils";

// Each client gets its own simulated IP through this header, like behind Tailscale Funnel
const ENTETE_IP = "x-forwarded-for";
const depuis = (env: Environnement, ip: string) => env.client({ [ENTETE_IP]: ip });

describe("abuse protection", () => {
  describe("RateLimiter", () => {
    it("refuses past the limit, then allows again after the window", () => {
      let maintenant = 0;
      const limiteur = new RateLimiter(2, 1000, () => maintenant);
      assert.equal(limiteur.take("a"), true);
      assert.equal(limiteur.take("a"), true);
      assert.equal(limiteur.take("a"), false);
      assert.equal(limiteur.take("b"), true); // other keys are independent
      maintenant = 1000;
      assert.equal(limiteur.take("a"), true);
    });

    it("keeps memory bounded when flooded with keys", () => {
      const limiteur = new RateLimiter(1, 1000, () => 0, 100);
      for (let i = 0; i < 10_000; i++) limiteur.record(`ip-${i}`);
      assert.ok((limiteur as unknown as { counters: Map<string, unknown> }).counters.size <= 100);
    });
  });

  describe("clientIp", () => {
    const requete = (entetes: { [nom: string]: string }) => ({ headers: entetes, socket: { remoteAddress: "172.18.0.3" } });

    it("takes the last value of the proxy header, which a client cannot forge", () => {
      assert.equal(clientIp(requete({ "x-forwarded-for": "1.2.3.4, 9.9.9.9" }), "X-Forwarded-For"), "9.9.9.9");
      assert.equal(clientIp(requete({ "x-forwarded-for": "9.9.9.9" }), "x-forwarded-for"), "9.9.9.9");
    });

    it("falls back to the socket address", () => {
      assert.equal(clientIp(requete({}), "x-forwarded-for"), "172.18.0.3");
      assert.equal(clientIp(requete({ "x-forwarded-for": "1.2.3.4" })), "172.18.0.3");
    });
  });

  describe("login", () => {
    let env: Environnement;

    before(async () => {
      env = await demarrer({ enteteIpClient: ENTETE_IP, limites: { failedLoginsPerIp: 3, failedLoginsPerPseudo: 5 } });
      await depuis(env, "10.0.0.1").inscrire("Maxbo", "bon-mot-de-passe");
    });

    after(async () => {
      await env.fermer();
    });

    it("blocks an IP after too many failed logins, even with the right password, for 15 minutes", async () => {
      const bot = depuis(env, "6.6.6.6");
      for (let i = 0; i < 3; i++) {
        assert.equal((await bot.post("/api/session", { pseudo: "Maxbo", motDePasse: "essai-" + i })).statut, 401);
      }
      const bloque = await bot.post("/api/session", { pseudo: "Maxbo", motDePasse: "bon-mot-de-passe" });
      assert.equal(bloque.statut, 429);

      // Another IP can still log in
      assert.equal((await depuis(env, "10.0.0.2").post("/api/session", { pseudo: "Maxbo", motDePasse: "bon-mot-de-passe" })).statut, 200);

      env.avancer(FAILED_LOGIN_WINDOW_MS);
      assert.equal((await bot.post("/api/session", { pseudo: "Maxbo", motDePasse: "bon-mot-de-passe" })).statut, 200);
    });

    it("blocks a pseudo guessed from many IPs", async () => {
      for (let i = 0; i < 5; i++) {
        assert.equal((await depuis(env, `7.7.7.${i}`).post("/api/session", { pseudo: "maxbo", motDePasse: "essai-" + i })).statut, 401);
      }
      assert.equal((await depuis(env, "7.7.7.99").post("/api/session", { pseudo: "Maxbo", motDePasse: "bon-mot-de-passe" })).statut, 429);
      env.avancer(FAILED_LOGIN_WINDOW_MS);
    });
  });

  describe("server load", () => {
    let env: Environnement;

    before(async () => {
      env = await demarrer({ enteteIpClient: ENTETE_IP, limites: { apiRequestsPerIpPerMinute: 5, passwordChecksPerMinute: 2 } });
    });

    after(async () => {
      await env.fermer();
    });

    it("limits API requests per IP and per minute", async () => {
      const bot = depuis(env, "6.6.6.6");
      for (let i = 0; i < 5; i++) assert.equal((await bot.get("/api/sante")).statut, 200);
      assert.equal((await bot.get("/api/sante")).statut, 429);
      assert.equal((await depuis(env, "10.0.0.1").get("/api/sante")).statut, 200);
      env.avancer(MINUTE_MS);
      assert.equal((await bot.get("/api/sante")).statut, 200);
    });

    it("caps password hashing for the whole server", async () => {
      for (let i = 0; i < 2; i++) {
        assert.equal((await depuis(env, `8.8.8.${i}`).post("/api/session", { pseudo: "x" + i, motDePasse: "mot-de-passe" })).statut, 401);
      }
      assert.equal((await depuis(env, "8.8.8.50").post("/api/session", { pseudo: "y", motDePasse: "mot-de-passe" })).statut, 429);
      env.avancer(MINUTE_MS);
    });
  });

  describe("invite-only sign-up", () => {
    let env: Environnement;

    before(async () => {
      env = await demarrer({ enteteIpClient: ENTETE_IP, inscriptionSurInvitation: true, limites: { signUpsPerIp: 3 } });
    });

    after(async () => {
      await env.fermer();
    });

    it("lets the very first account in without an invite, then requires one", async () => {
      const admin = depuis(env, "10.0.0.1");
      await admin.inscrire("Admin");
      const groupe = (await admin.post("/api/groupes", { nom: "Les amis" })).corps.groupe;

      const sansInvitation = await depuis(env, "10.0.0.2").post("/api/comptes", { pseudo: "Inconnu", motDePasse: "mot-de-passe" });
      assert.equal(sansInvitation.statut, 403);
      const mauvaisCode = await depuis(env, "10.0.0.2").post("/api/comptes", { pseudo: "Inconnu", motDePasse: "mot-de-passe", codeInvitation: "faux" });
      assert.equal(mauvaisCode.statut, 403);

      const ami = depuis(env, "10.0.0.3");
      const creation = await ami.post("/api/comptes", { pseudo: "Ami", motDePasse: "mot-de-passe", codeInvitation: groupe.codeInvitation });
      assert.equal(creation.statut, 201);
      const groupes = (await ami.get("/api/groupes")).corps.groupes;
      assert.deepEqual(
        groupes.map((g: { id: number }) => g.id),
        [groupe.id]
      ); // the new player is in the group of the invite
    });

    it("limits sign-up attempts per IP (invite codes cannot be guessed)", async () => {
      const bot = depuis(env, "6.6.6.6");
      for (let i = 0; i < 3; i++) {
        assert.equal((await bot.post("/api/comptes", { pseudo: "Bot" + i, motDePasse: "mot-de-passe", codeInvitation: "essai" + i })).statut, 403);
      }
      assert.equal((await bot.post("/api/comptes", { pseudo: "Bot", motDePasse: "mot-de-passe", codeInvitation: "essai" })).statut, 429);
      env.avancer(SIGN_UP_WINDOW_MS);
      assert.equal((await bot.post("/api/comptes", { pseudo: "Bot", motDePasse: "mot-de-passe", codeInvitation: "essai" })).statut, 403);
    });
  });
});
