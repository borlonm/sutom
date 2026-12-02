import { aujourdhui, Contexte, ErreurHttp } from "./contexte";
import { estDateValide, PREMIERE_GRILLE } from "./dates";
import { addMonths, clamp, round2 } from "./scoring";

// Seasons of a tournament (#11): the admin picks the start date and the length in months (default 4).
// When a season ends, the next one starts by itself with the same settings (and the same fixed handicaps).

export type HandicapMode = "fixe" | "flottant";

export interface Season {
  id: number;
  groupId: number;
  name: string;
  start: string; // first day
  end: string; // first day after the season
  months: number;
  handicapMode: HandicapMode;
}

export const DEFAULT_MONTHS = 4;
export const HANDICAP_LIMIT = 1;

interface SeasonRow {
  id: number;
  groupe_id: number;
  nom: string;
  debut: string;
  duree_mois: number;
  mode_handicap: HandicapMode;
}

function toSeason(row: SeasonRow): Season {
  return {
    id: row.id,
    groupId: row.groupe_id,
    name: row.nom,
    start: row.debut,
    end: addMonths(row.debut, row.duree_mois),
    months: row.duree_mois,
    handicapMode: row.mode_handicap,
  };
}

function rows(ctx: Contexte, groupId: number): Array<Season> {
  return (ctx.bdd.prepare("SELECT * FROM saisons WHERE groupe_id = ? ORDER BY debut").all(groupId) as Array<SeasonRow>).map(toSeason);
}

// All seasons of a tournament, oldest first. Seasons that should have started by now are created on the way.
export function listSeasons(ctx: Contexte, groupId: number): Array<Season> {
  const today = aujourdhui(ctx);
  let seasons = rows(ctx, groupId);
  let last = seasons[seasons.length - 1];
  while (last && last.end <= today) {
    const previous = last;
    ctx.bdd.transaction(() => {
      const { lastInsertRowid } = ctx.bdd
        .prepare("INSERT INTO saisons (groupe_id, nom, debut, duree_mois, mode_handicap, cree_le) VALUES (?, ?, ?, ?, ?, ?)")
        .run(groupId, `Saison ${seasons.length + 1}`, previous.end, previous.months, previous.handicapMode, ctx.horloge());
      ctx.bdd
        .prepare("INSERT INTO handicaps (saison_id, joueur_id, valeur) SELECT ?, joueur_id, valeur FROM handicaps WHERE saison_id = ?")
        .run(lastInsertRowid, previous.id);
    })();
    seasons = rows(ctx, groupId);
    last = seasons[seasons.length - 1];
  }
  return seasons;
}

export function seasonOn(seasons: Array<Season>, date: string): Season | undefined {
  return seasons.find((season) => season.start <= date && date < season.end);
}

export function seasonOfGroup(ctx: Contexte, groupId: number, seasonId: number): Season {
  const season = listSeasons(ctx, groupId).find((candidate) => candidate.id === seasonId);
  if (!season) throw new ErreurHttp(404, "Saison introuvable.");
  return season;
}

export function hasStarted(ctx: Contexte, season: Season): boolean {
  return season.start <= aujourdhui(ctx);
}

export interface SeasonSettings {
  name?: unknown;
  start?: unknown;
  months?: unknown;
  handicapMode?: unknown;
}

function validName(name: unknown): string {
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 40) {
    throw new ErreurHttp(400, "Le nom de la saison doit faire entre 1 et 40 caractères.");
  }
  return name.trim();
}

function validStart(start: unknown): string {
  if (typeof start !== "string" || !estDateValide(start) || start < PREMIERE_GRILLE) throw new ErreurHttp(400, "Date de début invalide.");
  return start;
}

function validMonths(months: unknown): number {
  if (typeof months !== "number" || !Number.isInteger(months) || months < 1 || months > 24) {
    throw new ErreurHttp(400, "La durée d'une saison va de 1 à 24 mois.");
  }
  return months;
}

function validMode(mode: unknown): HandicapMode {
  if (mode !== "fixe" && mode !== "flottant") throw new ErreurHttp(400, "Handicap : « fixe » ou « flottant ».");
  return mode;
}

function checkNoOverlap(seasons: Array<Season>, start: string, end: string, ignoreId?: number): void {
  const overlap = seasons.find((season) => season.id !== ignoreId && season.start < end && start < season.end);
  if (overlap) throw new ErreurHttp(409, `Ces dates chevauchent la saison « ${overlap.name} » (${overlap.start} → ${overlap.end}).`);
}

export function createSeason(ctx: Contexte, groupId: number, settings: SeasonSettings): Season {
  const seasons = listSeasons(ctx, groupId);
  const start = validStart(settings.start);
  const months = settings.months === undefined ? DEFAULT_MONTHS : validMonths(settings.months);
  const mode = settings.handicapMode === undefined ? "fixe" : validMode(settings.handicapMode);
  const name = settings.name === undefined || settings.name === "" ? `Saison ${seasons.length + 1}` : validName(settings.name);
  checkNoOverlap(seasons, start, addMonths(start, months));

  const { lastInsertRowid } = ctx.bdd
    .prepare("INSERT INTO saisons (groupe_id, nom, debut, duree_mois, mode_handicap, cree_le) VALUES (?, ?, ?, ?, ?, ?)")
    .run(groupId, name, start, months, mode, ctx.horloge());
  return seasonOfGroup(ctx, groupId, Number(lastInsertRowid));
}

// The name can always change; dates, length and handicap mode only before the season starts
export function updateSeason(ctx: Contexte, season: Season, settings: SeasonSettings): Season {
  const name = settings.name === undefined ? season.name : validName(settings.name);
  let { start, months, handicapMode } = season;
  if (settings.start !== undefined || settings.months !== undefined || settings.handicapMode !== undefined) {
    if (hasStarted(ctx, season)) throw new ErreurHttp(409, "La saison a commencé : ses dates et son mode de handicap sont verrouillés.");
    start = settings.start === undefined ? start : validStart(settings.start);
    months = settings.months === undefined ? months : validMonths(settings.months);
    handicapMode = settings.handicapMode === undefined ? handicapMode : validMode(settings.handicapMode);
    checkNoOverlap(listSeasons(ctx, season.groupId), start, addMonths(start, months), season.id);
  }
  ctx.bdd
    .prepare("UPDATE saisons SET nom = ?, debut = ?, duree_mois = ?, mode_handicap = ? WHERE id = ?")
    .run(name, start, months, handicapMode, season.id);
  return seasonOfGroup(ctx, season.groupId, season.id);
}

export function deleteSeason(ctx: Contexte, season: Season): void {
  if (hasStarted(ctx, season)) throw new ErreurHttp(409, "Une saison commencée ne peut pas être supprimée.");
  ctx.bdd.prepare("DELETE FROM saisons WHERE id = ?").run(season.id);
}

export function fixedHandicaps(ctx: Contexte, seasonId: number): Map<number, number> {
  const lines = ctx.bdd.prepare("SELECT joueur_id, valeur FROM handicaps WHERE saison_id = ?").all(seasonId) as Array<{ joueur_id: number; valeur: number }>;
  return new Map(lines.map((line) => [line.joueur_id, line.valeur]));
}

// Fixed handicaps can change at any time: the whole season is recalculated (points are never stored)
export function setFixedHandicaps(ctx: Contexte, season: Season, values: unknown, memberIds: Array<number>): Map<number, number> {
  if (season.handicapMode !== "fixe") throw new ErreurHttp(409, "Cette saison a un handicap flottant, calculé automatiquement.");
  if (typeof values !== "object" || values === null) throw new ErreurHttp(400, "Handicaps invalides.");
  const entries = Object.entries(values as { [id: string]: unknown }).map(([id, value]) => {
    const playerId = Number(id);
    if (!memberIds.includes(playerId)) throw new ErreurHttp(400, "Ce joueur ne fait pas partie du tournoi.");
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > HANDICAP_LIMIT) {
      throw new ErreurHttp(400, `Un handicap va de −${HANDICAP_LIMIT} à +${HANDICAP_LIMIT}.`);
    }
    return [playerId, round2(clamp(value, -HANDICAP_LIMIT, HANDICAP_LIMIT))] as [number, number];
  });
  const upsert = ctx.bdd.prepare(
    "INSERT INTO handicaps (saison_id, joueur_id, valeur) VALUES (?, ?, ?) ON CONFLICT (saison_id, joueur_id) DO UPDATE SET valeur = excluded.valeur"
  );
  ctx.bdd.transaction(() => entries.forEach(([playerId, value]) => upsert.run(season.id, playerId, value)))();
  return fixedHandicaps(ctx, season.id);
}
