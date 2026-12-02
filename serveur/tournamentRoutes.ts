import { Request, Response, Router } from "express";
import { Joueur } from "./comptes";
import { aujourdhui, Contexte, ErreurHttp } from "./contexte";
import { decalerDate } from "./dates";
import { Groupe, groupeDuMembre, membresDuGroupe, ResultatsDuJour } from "./groupes";
import { round2 } from "./scoring";
import { createSeason, deleteSeason, fixedHandicaps, hasStarted, listSeasons, Season, seasonOfGroup, seasonOn, setFixedHandicaps, updateSeason } from "./seasons";
import { computeDays, firstDay, seasonWinners, standings } from "./standings";
import { motVisible } from "./parties";
import { membresDuGroupe as membres } from "./groupes";

// Seasons, handicaps and rankings of a tournament (#11, #13, #15), and the points added to the daily results (#14)

type Route = (req: Request, res: Response) => Promise<unknown> | unknown;

export interface Helpers {
  route: (handler: Route) => (req: Request, res: Response, next: (erreur?: unknown) => void) => void;
  exigerJoueur: (res: Response) => Joueur;
  idDepuis: (parametre: string) => number;
}

export interface SeasonApi {
  id: number;
  nom: string;
  debut: string;
  fin: string; // last day of the season
  dureeMois: number;
  modeHandicap: Season["handicapMode"];
  commencee: boolean;
  terminee: boolean;
  enCours: boolean;
}

export function seasonApi(ctx: Contexte, season: Season): SeasonApi {
  const today = aujourdhui(ctx);
  return {
    id: season.id,
    nom: season.name,
    debut: season.start,
    fin: decalerDate(season.end, -1),
    dureeMois: season.months,
    modeHandicap: season.handicapMode,
    commencee: hasStarted(ctx, season),
    terminee: season.end <= today,
    enCours: season.start <= today && today < season.end,
  };
}

// Daily results with each player's points, rank and handicap (computed once for the whole range)
export function withPoints<T extends ResultatsDuJour>(ctx: Contexte, groupId: number, results: Array<T>): Array<T> {
  if (results.length === 0) return results;
  const dates = results.map((result) => result.date).sort();
  const days = new Map(computeDays(ctx, groupId, dates[0], dates[dates.length - 1]).map((day) => [day.date, day]));
  return results.map((result) => {
    const day = days.get(result.date);
    return {
      ...result,
      saison: day?.season ? { id: day.season.id, nom: day.season.name } : null,
      joueurs: result.joueurs.map((joueur) => {
        const points = day?.points.get(joueur.id);
        return { ...joueur, rang: points?.rank ?? null, points: points ? round2(points.points) : null, handicap: points?.handicap ?? 0 };
      }),
    };
  });
}

export function addTournamentRoutes(api: Router, ctx: Contexte, { route, exigerJoueur, idDepuis }: Helpers): void {
  const membre = (req: Request, res: Response): { joueur: Joueur; groupe: Groupe } => {
    const joueur = exigerJoueur(res);
    return { joueur, groupe: groupeDuMembre(ctx, idDepuis(req.params.id), joueur.id) };
  };
  const admin = (req: Request, res: Response) => {
    const acces = membre(req, res);
    if (acces.groupe.adminId !== acces.joueur.id) throw new ErreurHttp(403, "Seul l'admin du tournoi peut faire ça.");
    return acces;
  };

  // --- Seasons ---

  api.get(
    "/groupes/:id/saisons",
    route((req, res) => {
      const { groupe } = membre(req, res);
      return { saisons: listSeasons(ctx, groupe.id).map((season) => seasonApi(ctx, season)) };
    })
  );

  api.post(
    "/groupes/:id/saisons",
    route((req, res) => {
      const { groupe } = admin(req, res);
      const season = createSeason(ctx, groupe.id, { name: req.body.nom, start: req.body.debut, months: req.body.dureeMois, handicapMode: req.body.modeHandicap });
      res.status(201);
      return { saison: seasonApi(ctx, season) };
    })
  );

  api.patch(
    "/groupes/:id/saisons/:saison",
    route((req, res) => {
      const { groupe } = admin(req, res);
      const season = seasonOfGroup(ctx, groupe.id, idDepuis(req.params.saison));
      const updated = updateSeason(ctx, season, { name: req.body.nom, start: req.body.debut, months: req.body.dureeMois, handicapMode: req.body.modeHandicap });
      return { saison: seasonApi(ctx, updated) };
    })
  );

  api.delete(
    "/groupes/:id/saisons/:saison",
    route((req, res) => {
      const { groupe } = admin(req, res);
      deleteSeason(ctx, seasonOfGroup(ctx, groupe.id, idDepuis(req.params.saison)));
      return { ok: true };
    })
  );

  // Handicaps of a season: fixed values set by the admin, or today's floating values
  api.get(
    "/groupes/:id/saisons/:saison/handicaps",
    route((req, res) => {
      const { groupe } = membre(req, res);
      const season = seasonOfGroup(ctx, groupe.id, idDepuis(req.params.saison));
      const today = aujourdhui(ctx);
      const fixed = fixedHandicaps(ctx, season.id);
      const floating = season.handicapMode === "flottant" && seasonOn([season], today) ? computeDays(ctx, groupe.id, today, today)[0]?.points : undefined;
      return {
        saison: seasonApi(ctx, season),
        handicaps: membresDuGroupe(ctx, groupe.id).map((joueur) => ({
          joueur,
          valeur: season.handicapMode === "fixe" ? fixed.get(joueur.id) ?? 0 : floating?.get(joueur.id)?.playerHandicap ?? 0,
        })),
      };
    })
  );

  api.put(
    "/groupes/:id/saisons/:saison/handicaps",
    route((req, res) => {
      const { groupe } = admin(req, res);
      const season = seasonOfGroup(ctx, groupe.id, idDepuis(req.params.saison));
      const memberIds = membresDuGroupe(ctx, groupe.id).map((joueur) => joueur.id);
      const values = setFixedHandicaps(ctx, season, req.body.handicaps, memberIds);
      return { handicaps: memberIds.map((id) => ({ joueurId: id, valeur: values.get(id) ?? 0 })) };
    })
  );

  // --- Cumulative points chart (#16): one line per player, day by day (no spoiler: same days as the ranking) ---

  api.get(
    "/groupes/:id/courbe",
    route((req, res) => {
      const { joueur, groupe } = membre(req, res);
      const seasons = listSeasons(ctx, groupe.id);
      const periode = typeof req.query.periode === "string" ? req.query.periode : "courante";
      const season = periode === "courante" ? seasonOn(seasons, aujourdhui(ctx)) : seasonOfGroup(ctx, groupe.id, idDepuis(periode));
      if (!season) return { dates: [], series: [] };
      const today = aujourdhui(ctx);
      const last = decalerDate(season.end, -1) < today ? decalerDate(season.end, -1) : today;
      const days = season.start <= last ? computeDays(ctx, groupe.id, season.start, last).filter((day) => motVisible(ctx, joueur.id, day.date)) : [];
      return {
        dates: days.map((day) => day.date),
        series: membres(ctx, groupe.id).map((membreDuGroupe) => {
          let cumul = 0;
          return {
            joueur: membreDuGroupe,
            cumul: days.map((day) => {
              cumul += day.points.get(membreDuGroupe.id)?.points ?? 0;
              return round2(cumul);
            }),
          };
        }),
      };
    })
  );

  // --- Rankings ---
  // ?periode=courante (default) | tout | <season id>

  api.get(
    "/groupes/:id/classement",
    route((req, res) => {
      const { joueur, groupe } = membre(req, res);
      const seasons = listSeasons(ctx, groupe.id);
      const periode = typeof req.query.periode === "string" ? req.query.periode : "courante";
      const base = { saisons: seasons.map((season) => seasonApi(ctx, season)) };

      if (periode === "tout") {
        const winners = seasonWinners(ctx, groupe.id, joueur.id);
        const lignes = standings(ctx, groupe.id, joueur.id, firstDay(ctx, groupe.id), aujourdhui(ctx)).map((row) => ({
          ...row,
          seasonsWon: [...winners.values()].filter((ids) => ids.includes(row.id)).length,
        }));
        return { ...base, periode: { type: "tout", saison: null }, lignes };
      }

      const season = periode === "courante" ? seasonOn(seasons, aujourdhui(ctx)) : seasonOfGroup(ctx, groupe.id, idDepuis(periode));
      if (!season) return { ...base, periode: { type: "courante", saison: null }, lignes: [] };
      return {
        ...base,
        periode: { type: "saison", saison: seasonApi(ctx, season) },
        lignes: standings(ctx, groupe.id, joueur.id, season.start, decalerDate(season.end, -1)),
      };
    })
  );
}
