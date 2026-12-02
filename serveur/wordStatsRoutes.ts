import { Request, Response, Router } from "express";
import { Joueur } from "./comptes";
import { aujourdhui, Contexte, ErreurHttp } from "./contexte";
import { decalerDate, numeroGrille, PREMIERE_GRILLE } from "./dates";
import { nettoyerMot } from "./mots";

// Statistics about all the official words that came out (#33). Today's and yesterday's words are never included:
// they can still be played.

type Route = (req: Request, res: Response) => Promise<unknown> | unknown;

interface Helpers {
  route: (handler: Route) => (req: Request, res: Response, next: (erreur?: unknown) => void) => void;
  exigerJoueur: (res: Response) => Joueur;
}

function archive(ctx: Contexte): Array<{ date: string; mot: string }> {
  return ctx.bdd
    .prepare("SELECT date, mot FROM mots_du_jour WHERE date >= ? AND date <= ? ORDER BY date")
    .all(PREMIERE_GRILLE, decalerDate(aujourdhui(ctx), -2)) as Array<{ date: string; mot: string }>;
}

function compter<T>(valeurs: Array<T>): Array<{ valeur: T; nb: number }> {
  const compte = new Map<T, number>();
  for (const valeur of valeurs) compte.set(valeur, (compte.get(valeur) ?? 0) + 1);
  return [...compte.entries()].map(([valeur, nb]) => ({ valeur, nb })).sort((a, b) => b.nb - a.nb);
}

export function addWordStatsRoutes(api: Router, ctx: Contexte, { route, exigerJoueur }: Helpers): void {
  api.get(
    "/mots/statistiques",
    route((req, res) => {
      exigerJoueur(res);
      const mots = archive(ctx);
      const parMot = new Map<string, Array<string>>();
      for (const { date, mot } of mots) parMot.set(mot, [...(parMot.get(mot) ?? []), date]);
      const lettres = mots.flatMap(({ mot }) => mot.split(""));
      const plusDeLettresRepetees = mots
        .map(({ date, mot }) => ({ date, mot, repetition: Math.max(...compter(mot.split("")).map((ligne) => ligne.nb)) }))
        .sort((a, b) => b.repetition - a.repetition || a.date.localeCompare(b.date))
        .slice(0, 10);

      return {
        premiere: mots[0]?.date ?? null,
        derniere: mots[mots.length - 1]?.date ?? null,
        total: mots.length,
        distincts: parMot.size,
        parLongueur: compter(mots.map(({ mot }) => mot.length)).sort((a, b) => a.valeur - b.valeur),
        premieresLettres: compter(mots.map(({ mot }) => mot[0])),
        lettres: compter(lettres).map(({ valeur, nb }) => ({ valeur, nb, pourcentage: Math.round((1000 * nb) / lettres.length) / 10 })),
        repetes: [...parMot.entries()]
          .filter(([, dates]) => dates.length > 1)
          .map(([mot, dates]) => ({ mot, dates: dates.map((date) => ({ date, numero: numeroGrille(date) })) })),
        lettresRepetees: plusDeLettresRepetees.map(({ date, mot, repetition }) => ({ date, numero: numeroGrille(date), mot, repetition })),
      };
    })
  );

  // Which days did a word come out?
  api.get(
    "/mots/recherche",
    route((req, res) => {
      exigerJoueur(res);
      if (typeof req.query.mot !== "string" || req.query.mot.length > 20) throw new ErreurHttp(400, "Mot manquant.");
      const recherche = nettoyerMot(req.query.mot);
      if (recherche.length < 2) throw new ErreurHttp(400, "Tapez au moins 2 lettres.");
      const trouves = archive(ctx).filter(({ mot }) => mot.startsWith(recherche)).slice(0, 50);
      return { resultats: trouves.map(({ date, mot }) => ({ date, numero: numeroGrille(date), mot })) };
    })
  );
}
