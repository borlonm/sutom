import express, { NextFunction, Request, Response } from "express";
import {
  COULEURS,
  creerSession,
  DUREE_SESSION_MS,
  hasherMotDePasse,
  Joueur,
  joueurDepuisSession,
  lireCookie,
  NOM_COOKIE_SESSION,
  supprimerSession,
  validerCouleur,
  validerMotDePasse,
  validerPseudo,
  verifierMotDePasse,
} from "./comptes";
import { Contexte, ErreurHttp, resoudreDate } from "./contexte";
import {
  creerGroupe,
  groupeDuMembre,
  groupesDuJoueur,
  historiqueDuGroupe,
  joursDuGroupe,
  lireGroupeParCode,
  membresDuGroupe,
  profilJoueur,
  regenererCodeInvitation,
  rejoindreGroupe,
  resultatsDuJour,
  validerNomGroupe,
} from "./groupes";
import { MotIndisponible } from "./motsDuJour";
import { commencerPartie, etatPartie, motVisible, proposerMot } from "./parties";
import { clientIp, FAILED_LOGIN_WINDOW_MS, MINUTE_MS, RateLimiter, SIGN_UP_WINDOW_MS } from "./rateLimit";
import { addTournamentRoutes, withPoints } from "./tournamentRoutes";
import { addAdminRoutes } from "./adminRoutes";
import { addDashboardRoutes } from "./dashboardRoutes";
import { addWordStatsRoutes } from "./wordStatsRoutes";

type Route = (req: Request, res: Response) => Promise<unknown> | unknown;

export const POLITIQUE_CONTENU = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

// Express 4 ne rattrape pas les promesses rejetées : on centralise la gestion d'erreur ici
function route(traitement: Route) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => traitement(req, res))
      .then((corps) => {
        if (!res.headersSent) res.json(corps ?? { ok: true });
      })
      .catch(next);
  };
}

function joueurConnecte(res: Response): Joueur | undefined {
  return res.locals.joueur as Joueur | undefined;
}

function exigerJoueur(res: Response): Joueur {
  const joueur = joueurConnecte(res);
  if (!joueur) throw new ErreurHttp(401, "Connectez-vous pour continuer.");
  return joueur;
}

function idDepuis(parametre: string): number {
  const id = Number(parametre);
  if (!Number.isInteger(id) || id <= 0) throw new ErreurHttp(404, "Introuvable.");
  return id;
}

export function creerApp(ctx: Contexte): express.Express {
  const app = express();
  app.disable("x-powered-by");

  // Security headers: everything is loaded from the site itself, and no other site may embed it.
  // Inline styles stay allowed (style attributes in index.html and the game); inline scripts do not.
  app.use((req, res, next) => {
    res.setHeader("Content-Security-Policy", POLITIQUE_CONTENU);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
    next();
  });

  // Le mot du jour reste côté serveur : on ne sert jamais de fichier de mots
  app.use("/mots", (req, res) => res.status(404).end());
  app.use("/", express.static("public/"));
  app.use("/js", express.static("public/js/"));
  app.use("/ts", express.static("ts/"));
  app.use("/node_modules/requirejs/require.js", express.static("node_modules/requirejs/require.js"));

  const api = express.Router();

  // Abuse protection (see rateLimit.ts), checked before any parsing or database work
  const requetesParIp = new RateLimiter(ctx.limites.apiRequestsPerIpPerMinute, MINUTE_MS, ctx.horloge);
  const echecsParIp = new RateLimiter(ctx.limites.failedLoginsPerIp, FAILED_LOGIN_WINDOW_MS, ctx.horloge);
  const echecsParPseudo = new RateLimiter(ctx.limites.failedLoginsPerPseudo, FAILED_LOGIN_WINDOW_MS, ctx.horloge);
  const inscriptionsParIp = new RateLimiter(ctx.limites.signUpsPerIp, SIGN_UP_WINDOW_MS, ctx.horloge);
  const hachages = new RateLimiter(ctx.limites.passwordChecksPerMinute, MINUTE_MS, ctx.horloge);
  let enteteIpSignale = false;

  api.use((req, res, next) => {
    res.locals.ip = clientIp(req, ctx.enteteIpClient);
    // Go-live check (deploy/check.sh): the first API request says where the visitor's IP was read
    if (ctx.enteteIpClient && !enteteIpSignale) {
      enteteIpSignale = true;
      if (req.headers[ctx.enteteIpClient.toLowerCase()] === undefined) {
        console.warn(`Client IP check: header ${ctx.enteteIpClient} missing, every request shares the same per-IP limits (${res.locals.ip}).`);
      } else {
        console.log(`Client IP check: OK, visitor IP read from ${ctx.enteteIpClient} (${res.locals.ip}).`);
      }
    }
    if (!requetesParIp.take(res.locals.ip)) return next(new ErreurHttp(429, "Trop de requêtes. Réessayez dans une minute."));
    next();
  });
  const exigerHachagePossible = () => {
    if (!hachages.take("global")) throw new ErreurHttp(429, "Le serveur est très sollicité. Réessayez dans une minute.");
  };

  api.use(express.json({ limit: "10kb" }));

  // Protection CSRF : toute requête qui modifie quelque chose doit être en JSON
  // (un formulaire d'un autre site ne peut pas envoyer ce type de contenu sans autorisation CORS)
  api.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD" && !req.is("application/json")) {
      return next(new ErreurHttp(415, "Les requêtes doivent être envoyées en JSON."));
    }
    next();
  });

  api.use((req, res, next) => {
    const jeton = lireCookie(req.headers.cookie, NOM_COOKIE_SESSION);
    if (jeton) res.locals.joueur = joueurDepuisSession(ctx.bdd, jeton, ctx.horloge());
    next();
  });

  const ouvrirSession = (res: Response, joueurId: number) => {
    res.cookie(NOM_COOKIE_SESSION, creerSession(ctx.bdd, joueurId, ctx.horloge()), {
      httpOnly: true,
      sameSite: "lax",
      secure: ctx.cookieSecurise,
      maxAge: DUREE_SESSION_MS,
      path: "/",
    });
  };

  api.get("/sante", route(() => ({ ok: true })));

  // --- Comptes ---

  api.get("/moi", route((req, res) => ({ joueur: joueurConnecte(res) ?? null })));

  api.post(
    "/comptes",
    route(async (req, res) => {
      if (!inscriptionsParIp.take(res.locals.ip)) {
        throw new ErreurHttp(429, "Trop de tentatives de création de compte depuis cette connexion. Réessayez dans une heure.");
      }
      const pseudo = validerPseudo(req.body.pseudo);
      if (!pseudo) throw new ErreurHttp(400, "Pseudo invalide : 2 à 20 caractères (lettres, chiffres, espace, - _ .).");
      const motDePasse = validerMotDePasse(req.body.motDePasse);
      if (!motDePasse) throw new ErreurHttp(400, "Le mot de passe doit faire au moins 8 caractères.");
      const couleur =
        req.body.couleur === undefined ? COULEURS[Math.floor(Math.random() * COULEURS.length)] : validerCouleur(req.body.couleur);
      if (!couleur) throw new ErreurHttp(400, "Couleur invalide.");

      // Invite-only: the new player joins the group of the invite link. Only the very first account needs none.
      const groupeInvite = typeof req.body.codeInvitation === "string" ? lireGroupeParCode(ctx, req.body.codeInvitation) : undefined;
      if (ctx.inscriptionSurInvitation && !groupeInvite) {
        const { nb } = ctx.bdd.prepare("SELECT COUNT(*) AS nb FROM joueurs").get() as { nb: number };
        if (nb > 0) throw new ErreurHttp(403, "Il faut un lien d'invitation valable pour créer un compte : demandez-le à un membre du tournoi.");
      }

      exigerHachagePossible();
      const hash = await hasherMotDePasse(motDePasse);
      let joueurId: number;
      try {
        joueurId = ctx.bdd.transaction(() => {
          const resultat = ctx.bdd
            .prepare("INSERT INTO joueurs (pseudo, hash_mot_de_passe, couleur, cree_le) VALUES (?, ?, ?, ?)")
            .run(pseudo, hash, couleur, ctx.horloge());
          const id = Number(resultat.lastInsertRowid);
          if (groupeInvite) rejoindreGroupe(ctx, groupeInvite.id, id);
          return id;
        })();
      } catch (erreur) {
        if ((erreur as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") throw new ErreurHttp(409, "Ce pseudo est déjà pris.");
        throw erreur;
      }

      ouvrirSession(res, joueurId);
      res.status(201);
      return { joueur: { id: joueurId, pseudo, couleur } };
    })
  );

  api.patch(
    "/moi",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const pseudo = req.body.pseudo === undefined ? joueur.pseudo : validerPseudo(req.body.pseudo);
      if (!pseudo) throw new ErreurHttp(400, "Pseudo invalide : 2 à 20 caractères (lettres, chiffres, espace, - _ .).");
      const couleur = req.body.couleur === undefined ? joueur.couleur : validerCouleur(req.body.couleur);
      if (!couleur) throw new ErreurHttp(400, "Couleur invalide.");

      try {
        ctx.bdd.prepare("UPDATE joueurs SET pseudo = ?, couleur = ? WHERE id = ?").run(pseudo, couleur, joueur.id);
      } catch (erreur) {
        if ((erreur as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") throw new ErreurHttp(409, "Ce pseudo est déjà pris.");
        throw erreur;
      }
      return { joueur: { id: joueur.id, pseudo, couleur } };
    })
  );

  api.post(
    "/session",
    route(async (req, res) => {
      const ip: string = res.locals.ip;
      const clePseudo = typeof req.body.pseudo === "string" ? req.body.pseudo.trim().toLowerCase() : "";
      if (echecsParIp.isBlocked(ip) || echecsParPseudo.isBlocked(clePseudo)) {
        throw new ErreurHttp(429, "Trop de tentatives de connexion. Réessayez dans 15 minutes.");
      }
      exigerHachagePossible();

      const ligne =
        typeof req.body.pseudo === "string"
          ? (ctx.bdd
              .prepare("SELECT id, pseudo, couleur, hash_mot_de_passe AS hash FROM joueurs WHERE pseudo = ?")
              .get(req.body.pseudo.trim()) as (Joueur & { hash: string }) | undefined)
          : undefined;
      const motDePasseCorrect =
        ligne !== undefined && typeof req.body.motDePasse === "string" && (await verifierMotDePasse(req.body.motDePasse, ligne.hash));
      if (!ligne || !motDePasseCorrect) {
        echecsParIp.record(ip);
        echecsParPseudo.record(clePseudo);
        throw new ErreurHttp(401, "Pseudo ou mot de passe incorrect.");
      }

      echecsParPseudo.reset(clePseudo);
      ouvrirSession(res, ligne.id);
      return { joueur: { id: ligne.id, pseudo: ligne.pseudo, couleur: ligne.couleur } };
    })
  );

  api.delete(
    "/session",
    route((req, res) => {
      const jeton = lireCookie(req.headers.cookie, NOM_COOKIE_SESSION);
      if (jeton) supprimerSession(ctx.bdd, jeton);
      res.clearCookie(NOM_COOKIE_SESSION, { path: "/" });
      return { ok: true };
    })
  );

  // --- Parties ---

  api.get(
    "/parties/:date",
    route((req, res) => etatPartie(ctx, joueurConnecte(res)?.id, resoudreDate(ctx, req.params.date)))
  );

  api.post(
    "/parties/:date/commencer",
    route((req, res) => commencerPartie(ctx, exigerJoueur(res).id, resoudreDate(ctx, req.params.date)))
  );

  api.post(
    "/parties/:date/essais",
    route((req, res) => proposerMot(ctx, joueurConnecte(res)?.id, resoudreDate(ctx, req.params.date), req.body.mot))
  );

  // --- Groupes ---

  const versGroupeApi = (groupe: { id: number; nom: string; adminId: number; codeInvitation: string }, joueurId: number) => ({
    id: groupe.id,
    nom: groupe.nom,
    adminId: groupe.adminId,
    estAdmin: groupe.adminId === joueurId,
    codeInvitation: groupe.codeInvitation,
  });

  api.get(
    "/groupes",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      return { groupes: groupesDuJoueur(ctx, joueur.id).map((groupe) => versGroupeApi(groupe, joueur.id)) };
    })
  );

  api.post(
    "/groupes",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const nom = validerNomGroupe(req.body.nom);
      if (!nom) throw new ErreurHttp(400, "Le nom du tournoi doit faire entre 1 et 40 caractères.");
      res.status(201);
      return { groupe: versGroupeApi(creerGroupe(ctx, nom, joueur.id), joueur.id) };
    })
  );

  api.get(
    "/groupes/:id",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const groupe = groupeDuMembre(ctx, idDepuis(req.params.id), joueur.id);
      return { groupe: { ...versGroupeApi(groupe, joueur.id), membres: membresDuGroupe(ctx, groupe.id) } };
    })
  );

  api.post(
    "/groupes/:id/invitation",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const groupe = groupeDuMembre(ctx, idDepuis(req.params.id), joueur.id);
      if (groupe.adminId !== joueur.id) throw new ErreurHttp(403, "Seul l'admin du tournoi peut changer le lien d'invitation.");
      return { codeInvitation: regenererCodeInvitation(ctx, groupe.id) };
    })
  );

  // Aperçu d'une invitation (accessible sans compte, pour afficher le nom du groupe avant l'inscription)
  api.get(
    "/invitations/:code",
    route((req, res) => {
      const groupe = lireGroupeParCode(ctx, req.params.code);
      if (!groupe) throw new ErreurHttp(404, "Ce lien d'invitation n'est plus valable.");
      const joueur = joueurConnecte(res);
      return {
        groupe: { id: groupe.id, nom: groupe.nom, nbMembres: membresDuGroupe(ctx, groupe.id).length },
        dejaMembre: joueur !== undefined && membresDuGroupe(ctx, groupe.id).some((membre) => membre.id === joueur.id),
      };
    })
  );

  api.post(
    "/invitations/:code",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const groupe = lireGroupeParCode(ctx, req.params.code);
      if (!groupe) throw new ErreurHttp(404, "Ce lien d'invitation n'est plus valable.");
      rejoindreGroupe(ctx, groupe.id, joueur.id);
      return { groupe: versGroupeApi(groupe, joueur.id) };
    })
  );

  api.get(
    "/groupes/:id/resultats/:date",
    route(async (req, res) => {
      const joueur = exigerJoueur(res);
      const groupe = groupeDuMembre(ctx, idDepuis(req.params.id), joueur.id);
      const date = resoudreDate(ctx, req.params.date);
      // Pas de spoil : les résultats des autres restent masqués tant qu'on n'a pas trouvé le mot
      if (!motVisible(ctx, joueur.id, date)) throw new ErreurHttp(403, "Trouvez le mot pour voir les résultats du tournoi.");
      return withPoints(ctx, groupe.id, [resultatsDuJour(ctx, groupe.id, date, await ctx.motsDuJour.getMot(date))])[0];
    })
  );

  // Calendar of the results (#70): the days played in a month (the current one by default)
  api.get(
    "/groupes/:id/jours",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const groupe = groupeDuMembre(ctx, idDepuis(req.params.id), joueur.id);
      return joursDuGroupe(ctx, groupe.id, joueur.id, typeof req.query.mois === "string" ? req.query.mois : undefined);
    })
  );

  api.get(
    "/groupes/:id/historique",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const groupe = groupeDuMembre(ctx, idDepuis(req.params.id), joueur.id);
      const tri = req.query.tri === "difficulte" ? "difficulte" : "date";
      const limite = Math.min(Math.max(Number(req.query.limite) || 30, 1), 500);
      return { historique: withPoints(ctx, groupe.id, historiqueDuGroupe(ctx, groupe.id, joueur.id, tri, limite)) };
    })
  );

  addTournamentRoutes(api, ctx, { route, exigerJoueur, idDepuis });
  addDashboardRoutes(api, ctx, { route });
  addWordStatsRoutes(api, ctx, { route, exigerJoueur });
  addAdminRoutes(api, ctx, {
    route,
    exigerJoueur,
    idDepuis,
    ouvrirSession,
    tentativeAutorisee: (ip) => inscriptionsParIp.take(ip),
    exigerHachagePossible,
  });

  // --- Profils ---

  api.get(
    "/joueurs/:id",
    route((req, res) => ({ profil: profilJoueur(ctx, idDepuis(req.params.id), exigerJoueur(res).id) }))
  );

  api.use(() => {
    throw new ErreurHttp(404, "Route inconnue.");
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  api.use((erreur: unknown, req: Request, res: Response, next: NextFunction) => {
    if (erreur instanceof ErreurHttp) return res.status(erreur.statut).json({ erreur: erreur.message });
    // Word not stored: an old grid that was never imported, or today's word not fetched yet (the sync logs that case)
    if (erreur instanceof MotIndisponible) {
      return res.status(503).json({ erreur: "Cette grille n'est pas disponible pour le moment." });
    }
    if ((erreur as { type?: string }).type === "entity.parse.failed") return res.status(400).json({ erreur: "JSON invalide." });
    console.error(erreur);
    res.status(500).json({ erreur: "Erreur interne du serveur." });
  });

  app.use("/api", api);
  return app;
}
