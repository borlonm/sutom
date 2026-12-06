import { Request, Response, Router } from "express";
import { Joueur } from "./comptes";
import { aujourdhui, Contexte, ErreurHttp } from "./contexte";
import { decalerDate, numeroGrille, PREMIERE_GRILLE } from "./dates";
import { analyserMot, nettoyerMot, verifierProposition } from "./mots";

// Practice (#1) and completion (#34). Practice games never count in rankings or stats.
// - "hasard": a random word SUTOM could pick (#62: data/motsEntrainement.txt, built from Lexique), timed like a real grid
// - "archive": a random past official grid the player has not found yet; finding it counts toward the completion
// Today's and yesterday's grids are never offered (they can still be played for real).

type Route = (req: Request, res: Response) => Promise<unknown> | unknown;

interface Helpers {
  route: (handler: Route) => (req: Request, res: Response, next: (erreur?: unknown) => void) => void;
  exigerJoueur: (res: Response) => Joueur;
  idDepuis: (parametre: string) => number;
}

interface Entrainement {
  id: number;
  joueur_id: number;
  mot: string;
  date_grille: string | null;
  debut: number;
  fin: number | null;
  abandon: number;
  nb_essais: number;
}

// Last date an official grid can be practiced: before yesterday
function derniereDateArchive(ctx: Contexte): string {
  return decalerDate(aujourdhui(ctx), -2);
}

// Dates of the official grids the player found, for real or in practice
function datesTrouvees(ctx: Contexte, joueurId: number): Set<string> {
  const lignes = ctx.bdd
    .prepare(
      `SELECT date FROM parties WHERE joueur_id = ? AND fin IS NOT NULL
       UNION SELECT date_grille FROM entrainements WHERE joueur_id = ? AND fin IS NOT NULL AND abandon = 0 AND date_grille IS NOT NULL`
    )
    .all(joueurId, joueurId) as Array<{ date: string }>;
  return new Set(lignes.map((ligne) => ligne.date));
}

export function completion(ctx: Contexte, joueurId: number) {
  const archive = ctx.bdd
    .prepare("SELECT date, mot FROM mots_du_jour WHERE date >= ? AND date <= ?")
    .all(PREMIERE_GRILLE, derniereDateArchive(ctx)) as Array<{ date: string; mot: string }>;
  const trouvees = datesTrouvees(ctx, joueurId);
  const parLongueur = new Map<number, { total: number; trouves: number }>();
  for (const { date, mot } of archive) {
    const ligne = parLongueur.get(mot.length) ?? { total: 0, trouves: 0 };
    ligne.total++;
    if (trouvees.has(date)) ligne.trouves++;
    parLongueur.set(mot.length, ligne);
  }
  const trouves = archive.filter(({ date }) => trouvees.has(date)).length;
  return {
    total: archive.length,
    trouves,
    pourcentage: archive.length > 0 ? Math.round((1000 * trouves) / archive.length) / 10 : 0,
    parLongueur: [...parLongueur.entries()].sort(([a], [b]) => a - b).map(([longueur, ligne]) => ({ longueur, ...ligne })),
  };
}

export function addPracticeRoutes(api: Router, ctx: Contexte, { route, exigerJoueur, idDepuis }: Helpers): void {
  const longueurOk = (mot: string) => mot.length >= 6 && mot.length <= 10;
  const liste = [...(ctx.motsEntrainement ?? [])].filter((mot) => longueurOk(mot) && ctx.dictionnaire.has(mot));
  const proposables = liste.length > 0 ? liste : [...ctx.dictionnaire].filter(longueurOk);

  const lire = (joueurId: number, id: number): Entrainement => {
    const entrainement = ctx.bdd.prepare("SELECT * FROM entrainements WHERE id = ? AND joueur_id = ?").get(id, joueurId) as Entrainement | undefined;
    if (!entrainement) throw new ErreurHttp(404, "Partie d'entraînement introuvable.");
    return entrainement;
  };

  api.post(
    "/entrainements",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const source = req.body.source === "archive" ? "archive" : "hasard";
      let mot: string;
      let date: string | null = null;
      if (source === "archive") {
        const trouvees = datesTrouvees(ctx, joueur.id);
        const candidates = (
          ctx.bdd.prepare("SELECT date, mot FROM mots_du_jour WHERE date >= ? AND date <= ?").all(PREMIERE_GRILLE, derniereDateArchive(ctx)) as Array<{
            date: string;
            mot: string;
          }>
        ).filter((ligne) => !trouvees.has(ligne.date));
        if (candidates.length === 0) throw new ErreurHttp(409, "Vous avez trouvé toutes les anciennes grilles : bravo !");
        const choix = candidates[Math.floor(Math.random() * candidates.length)];
        mot = choix.mot;
        date = choix.date;
      } else {
        mot = proposables[Math.floor(Math.random() * proposables.length)];
      }
      const { lastInsertRowid } = ctx.bdd
        .prepare("INSERT INTO entrainements (joueur_id, mot, date_grille, debut) VALUES (?, ?, ?, ?)")
        .run(joueur.id, mot, date, ctx.horloge());
      res.status(201);
      return { id: Number(lastInsertRowid), source, longueur: mot.length, premiereLettre: mot[0], numero: date ? numeroGrille(date) : null };
    })
  );

  api.post(
    "/entrainements/:id/essais",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const entrainement = lire(joueur.id, idDepuis(req.params.id));
      if (entrainement.fin !== null) throw new ErreurHttp(409, "Cette partie d'entraînement est terminée.");
      if (typeof req.body.mot !== "string") throw new ErreurHttp(400, "Mot manquant.");
      const mot = nettoyerMot(req.body.mot);
      const erreur = verifierProposition(entrainement.mot, mot, ctx.dictionnaire);
      if (erreur) throw new ErreurHttp(400, erreur);

      const trouve = mot === entrainement.mot;
      const fin = trouve ? ctx.horloge() : null;
      ctx.bdd.prepare("UPDATE entrainements SET nb_essais = nb_essais + 1, fin = ? WHERE id = ?").run(fin, entrainement.id);
      // The server's time is the one shown at the end (#62), like a real grid
      return { resultats: analyserMot(entrainement.mot, mot), trouve, mot: trouve ? entrainement.mot : undefined, dureeMs: fin !== null ? fin - entrainement.debut : undefined };
    })
  );

  // Giving up is allowed in practice: the word is revealed, and an official grid given up does not count
  api.post(
    "/entrainements/:id/abandon",
    route((req, res) => {
      const joueur = exigerJoueur(res);
      const entrainement = lire(joueur.id, idDepuis(req.params.id));
      if (entrainement.fin === null) {
        ctx.bdd.prepare("UPDATE entrainements SET fin = ?, abandon = 1 WHERE id = ?").run(ctx.horloge(), entrainement.id);
      }
      return { mot: entrainement.mot };
    })
  );

  api.get(
    "/completion",
    route((req, res) => completion(ctx, exigerJoueur(res).id))
  );
}
