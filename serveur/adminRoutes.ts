import crypto from "crypto";
import { Request, Response, Router } from "express";
import { hasherMotDePasse, Joueur, validerMotDePasse, verifierMotDePasse } from "./comptes";
import { Contexte, ErreurHttp } from "./contexte";
import { estMembre, groupeDuMembre, groupesDuJoueur, membresDuGroupe } from "./groupes";

// Tournament admin tools (#32) and password reset by the admin (#6), plus leaving a tournament and deleting one's account.
// There is no email and no self-service "forgot password": only the admin of a tournament can create a reset link.

type Route = (req: Request, res: Response) => Promise<unknown> | unknown;

export interface AdminHelpers {
  route: (handler: Route) => (req: Request, res: Response, next: (erreur?: unknown) => void) => void;
  exigerJoueur: (res: Response) => Joueur;
  idDepuis: (parametre: string) => number;
  ouvrirSession: (res: Response, joueurId: number) => void;
  // false when this IP made too many attempts (shared with the sign-up limit)
  tentativeAutorisee: (ip: string) => boolean;
  exigerHachagePossible: () => void;
}

export const DUREE_LIEN_REINITIALISATION_MS = 24 * 3600 * 1000;

function hashCode(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

function lireReinitialisation(ctx: Contexte, code: unknown): { joueurId: number; pseudo: string } {
  if (typeof code !== "string" || code.length > 100) throw new ErreurHttp(404, "Ce lien de réinitialisation n'est pas valable.");
  const ligne = ctx.bdd
    .prepare(
      `SELECT r.joueur_id AS joueurId, j.pseudo FROM reinitialisations r JOIN joueurs j ON j.id = r.joueur_id
       WHERE r.hash_code = ? AND r.expire_le > ?`
    )
    .get(hashCode(code), ctx.horloge()) as { joueurId: number; pseudo: string } | undefined;
  if (!ligne) throw new ErreurHttp(404, "Ce lien de réinitialisation n'est plus valable : demandez-en un nouveau à l'admin de votre tournoi.");
  return ligne;
}

export function addAdminRoutes(api: Router, ctx: Contexte, h: AdminHelpers): void {
  const admin = (req: Request, res: Response) => {
    const joueur = h.exigerJoueur(res);
    const groupe = groupeDuMembre(ctx, h.idDepuis(req.params.id), joueur.id);
    if (groupe.adminId !== joueur.id) throw new ErreurHttp(403, "Seul l'admin du tournoi peut faire ça.");
    return { joueur, groupe };
  };
  const membreCible = (groupeId: number, parametre: string): number => {
    const cibleId = h.idDepuis(parametre);
    if (!estMembre(ctx, groupeId, cibleId)) throw new ErreurHttp(404, "Ce joueur ne fait pas partie du tournoi.");
    return cibleId;
  };

  // Remove a member (admin), or leave the tournament (any member except the admin)
  api.delete(
    "/groupes/:id/membres/:joueur",
    h.route((req, res) => {
      const joueur = h.exigerJoueur(res);
      const groupe = groupeDuMembre(ctx, h.idDepuis(req.params.id), joueur.id);
      const cibleId = req.params.joueur === "moi" ? joueur.id : membreCible(groupe.id, req.params.joueur);
      if (cibleId !== joueur.id && groupe.adminId !== joueur.id) throw new ErreurHttp(403, "Seul l'admin du tournoi peut retirer un membre.");
      if (cibleId === groupe.adminId) {
        throw new ErreurHttp(409, "L'admin ne peut pas quitter son tournoi : nommez d'abord un autre admin.");
      }
      ctx.bdd.prepare("DELETE FROM membres WHERE groupe_id = ? AND joueur_id = ?").run(groupe.id, cibleId);
      return { ok: true };
    })
  );

  // Hand over the admin role to another member
  api.post(
    "/groupes/:id/admin",
    h.route((req, res) => {
      const { groupe } = admin(req, res);
      const cibleId = membreCible(groupe.id, String(req.body.joueurId));
      ctx.bdd.prepare("UPDATE groupes SET admin_id = ? WHERE id = ?").run(cibleId, groupe.id);
      return { ok: true };
    })
  );

  // One-time password reset link for a member, valid 24 hours, to send them by hand
  api.post(
    "/groupes/:id/membres/:joueur/reinitialisation",
    h.route((req, res) => {
      const { joueur, groupe } = admin(req, res);
      const cibleId = membreCible(groupe.id, req.params.joueur);
      const code = crypto.randomBytes(24).toString("base64url");
      ctx.bdd.transaction(() => {
        ctx.bdd.prepare("DELETE FROM reinitialisations WHERE joueur_id = ?").run(cibleId);
        ctx.bdd
          .prepare("INSERT INTO reinitialisations (hash_code, joueur_id, cree_par, expire_le) VALUES (?, ?, ?, ?)")
          .run(hashCode(code), cibleId, joueur.id, ctx.horloge() + DUREE_LIEN_REINITIALISATION_MS);
      })();
      return { code, expireLe: ctx.horloge() + DUREE_LIEN_REINITIALISATION_MS };
    })
  );

  // Open the link: who is it for?
  api.get(
    "/reinitialisations/:code",
    h.route((req, res) => {
      if (!h.tentativeAutorisee(res.locals.ip)) throw new ErreurHttp(429, "Trop de tentatives depuis cette connexion. Réessayez dans une heure.");
      return { pseudo: lireReinitialisation(ctx, req.params.code).pseudo };
    })
  );

  // Choose the new password: every other session of the player is closed, and a new one is opened here
  api.post(
    "/reinitialisations/:code",
    h.route(async (req, res) => {
      if (!h.tentativeAutorisee(res.locals.ip)) throw new ErreurHttp(429, "Trop de tentatives depuis cette connexion. Réessayez dans une heure.");
      const { joueurId } = lireReinitialisation(ctx, req.params.code);
      const motDePasse = validerMotDePasse(req.body.motDePasse);
      if (!motDePasse) throw new ErreurHttp(400, "Le mot de passe doit faire au moins 8 caractères.");
      h.exigerHachagePossible();
      const hash = await hasherMotDePasse(motDePasse);
      ctx.bdd.transaction(() => {
        ctx.bdd.prepare("UPDATE joueurs SET hash_mot_de_passe = ? WHERE id = ?").run(hash, joueurId);
        ctx.bdd.prepare("DELETE FROM reinitialisations WHERE joueur_id = ?").run(joueurId);
        ctx.bdd.prepare("DELETE FROM sessions WHERE joueur_id = ?").run(joueurId);
      })();
      h.ouvrirSession(res, joueurId);
      const joueur = ctx.bdd.prepare("SELECT id, pseudo, couleur FROM joueurs WHERE id = ?").get(joueurId) as Joueur;
      return { joueur };
    })
  );

  // Delete one's own account (password required). A tournament where the player is alone is deleted with it;
  // the admin of a tournament with other members must hand over the role first.
  api.delete(
    "/moi",
    h.route(async (req, res) => {
      const joueur = h.exigerJoueur(res);
      h.exigerHachagePossible();
      const ligne = ctx.bdd.prepare("SELECT hash_mot_de_passe AS hash FROM joueurs WHERE id = ?").get(joueur.id) as { hash: string };
      if (typeof req.body.motDePasse !== "string" || !(await verifierMotDePasse(req.body.motDePasse, ligne.hash))) {
        throw new ErreurHttp(401, "Mot de passe incorrect.");
      }
      const administres = groupesDuJoueur(ctx, joueur.id).filter((groupe) => groupe.adminId === joueur.id);
      const bloquant = administres.find((groupe) => membresDuGroupe(ctx, groupe.id).length > 1);
      if (bloquant) throw new ErreurHttp(409, `Vous êtes l'admin de « ${bloquant.nom} » : nommez d'abord un autre admin.`);
      ctx.bdd.transaction(() => {
        for (const groupe of administres) ctx.bdd.prepare("DELETE FROM groupes WHERE id = ?").run(groupe.id);
        ctx.bdd.prepare("DELETE FROM joueurs WHERE id = ?").run(joueur.id);
      })();
      res.clearCookie("sutom_session", { path: "/" });
      return { ok: true };
    })
  );
}
