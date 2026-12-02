import { Request, Response, Router } from "express";
import { Joueur } from "./comptes";
import { aujourdhui, Contexte } from "./contexte";
import { decalerDate, numeroGrille } from "./dates";
import { groupesDuJoueur, membresDuGroupe, resultatsDuJour } from "./groupes";
import { motVisible } from "./parties";
import { median } from "./scoring";
import { listSeasons, seasonOn } from "./seasons";
import { standings } from "./standings";
import { seasonApi, withPoints } from "./tournamentRoutes";
import { completion } from "./practiceRoutes";

// Home page and player dashboard: everything the home screen shows, in one request

type Route = (req: Request, res: Response) => Promise<unknown> | unknown;

interface Helpers {
  route: (handler: Route) => (req: Request, res: Response, next: (erreur?: unknown) => void) => void;
}

type StatutGrille = "a-jouer" | "en-cours" | "trouve";

function statutGrille(ctx: Contexte, joueurId: number, date: string) {
  const partie = ctx.bdd
    .prepare("SELECT debut, fin, (SELECT COUNT(*) FROM essais e WHERE e.partie_id = p.id) AS nbEssais FROM parties p WHERE joueur_id = ? AND date = ?")
    .get(joueurId, date) as { debut: number; fin: number | null; nbEssais: number } | undefined;
  const statut: StatutGrille = !partie ? "a-jouer" : partie.fin === null ? "en-cours" : "trouve";
  return {
    date,
    numero: numeroGrille(date),
    statut,
    debut: partie?.debut ?? null,
    temps: partie && partie.fin !== null ? partie.fin - partie.debut : null,
    nbEssais: partie?.nbEssais ?? 0,
  };
}

// Personal stats over all games: found, times, current and best streak of days found in a row
function statsJoueur(ctx: Contexte, joueurId: number) {
  const parties = ctx.bdd
    .prepare("SELECT date, debut, fin FROM parties WHERE joueur_id = ? ORDER BY date")
    .all(joueurId) as Array<{ date: string; debut: number; fin: number | null }>;
  const trouvees = parties.filter((partie) => partie.fin !== null);
  const temps = trouvees.map((partie) => (partie.fin as number) - partie.debut);
  const jours = new Set(trouvees.map((partie) => partie.date));

  let meilleureSerie = 0;
  let serie = 0;
  let precedent: string | null = null;
  for (const partie of trouvees) {
    serie = precedent !== null && decalerDate(precedent, 1) === partie.date ? serie + 1 : 1;
    meilleureSerie = Math.max(meilleureSerie, serie);
    precedent = partie.date;
  }
  // The current streak is still alive if today's or yesterday's grid was found
  const today = aujourdhui(ctx);
  let jour = jours.has(today) ? today : decalerDate(today, -1);
  let serieActuelle = 0;
  while (jours.has(jour)) {
    serieActuelle++;
    jour = decalerDate(jour, -1);
  }

  return {
    nbParties: parties.length,
    nbTrouvees: trouvees.length,
    tempsMoyen: temps.length > 0 ? temps.reduce((somme, valeur) => somme + valeur, 0) / temps.length : null,
    tempsMedian: median(temps),
    meilleurTemps: temps.length > 0 ? Math.min(...temps) : null,
    serieActuelle,
    meilleureSerie,
  };
}

export function addDashboardRoutes(api: Router, ctx: Contexte, { route }: Helpers): void {
  api.get(
    "/accueil",
    route(async (req, res) => {
      const joueur = res.locals.joueur as Joueur | undefined;
      const today = aujourdhui(ctx);
      if (!joueur) return { joueur: null, aujourdhui: { date: today, numero: numeroGrille(today) } };

      const veille = decalerDate(today, -1);
      const tournois = await Promise.all(
        groupesDuJoueur(ctx, joueur.id).map(async (groupe) => {
          const membres = membresDuGroupe(ctx, groupe.id);
          const saison = seasonOn(listSeasons(ctx, groupe.id), today);
          const classement = saison ? standings(ctx, groupe.id, joueur.id, saison.start, decalerDate(saison.end, -1)) : [];
          const moi = classement.find((ligne) => ligne.id === joueur.id);

          // Comparison of the day: the full results once the player found the word, otherwise only how many found it
          const visible = motVisible(ctx, joueur.id, today);
          const mot = ctx.motsDuJour.lire(today);
          const resultats = visible && mot ? withPoints(ctx, groupe.id, [resultatsDuJour(ctx, groupe.id, today, mot)])[0] : null;
          const nbTrouves = (
            ctx.bdd
              .prepare(
                `SELECT COUNT(*) AS nb FROM parties p JOIN membres m ON m.joueur_id = p.joueur_id
                 WHERE m.groupe_id = ? AND p.date = ? AND p.fin IS NOT NULL`
              )
              .get(groupe.id, today) as { nb: number }
          ).nb;

          // "Qui paie l'apéro" (#19): the last of the current season; end of season (#20): podium of the season that just ended
          const seasons = listSeasons(ctx, groupe.id);
          const apero = classement.length >= 2 && classement.some((ligne) => ligne.points > 0) ? classement[classement.length - 1] : null;
          const terminee = seasons.filter((s) => s.end <= today && decalerDate(s.end, 14) > today).pop();
          const finDeSaison = terminee
            ? (() => {
                const lignes = standings(ctx, groupe.id, joueur.id, terminee.start, decalerDate(terminee.end, -1));
                return {
                  saison: seasonApi(ctx, terminee),
                  podium: lignes.slice(0, 3).map((ligne) => ({ id: ligne.id, pseudo: ligne.pseudo, couleur: ligne.couleur, rang: ligne.rank, points: ligne.points })),
                  apero: lignes.length >= 2 ? { id: lignes[lignes.length - 1].id, pseudo: lignes[lignes.length - 1].pseudo, couleur: lignes[lignes.length - 1].couleur } : null,
                };
              })()
            : null;

          return {
            id: groupe.id,
            apero: apero ? { id: apero.id, pseudo: apero.pseudo, couleur: apero.couleur } : null,
            finDeSaison,
            nom: groupe.nom,
            estAdmin: groupe.adminId === joueur.id,
            nbMembres: membres.length,
            saison: saison ? seasonApi(ctx, saison) : null,
            rang: moi?.rank ?? null,
            points: moi?.points ?? null,
            handicap: moi?.handicap ?? 0,
            podium: classement.slice(0, 3).map((ligne) => ({ id: ligne.id, pseudo: ligne.pseudo, couleur: ligne.couleur, rang: ligne.rank, points: ligne.points })),
            jour: { nbTrouves, resultats },
          };
        })
      );

      return {
        joueur,
        aujourdhui: statutGrille(ctx, joueur.id, today),
        veille: statutGrille(ctx, joueur.id, veille),
        stats: statsJoueur(ctx, joueur.id),
        completion: completion(ctx, joueur.id),
        tournois,
      };
    })
  );
}
