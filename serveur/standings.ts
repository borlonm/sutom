import { Joueur } from "./comptes";
import { aujourdhui, Contexte, estJouable } from "./contexte";
import { dateLocale, decalerDate } from "./dates";
import { motVisible } from "./parties";
import { dailyPoints, DayPoints, floatingHandicap, median, round2 } from "./scoring";
import { fixedHandicaps, listSeasons, Season, seasonOn } from "./seasons";

// Points of every day and rankings (#12, #13, #15), recalculated from the raw times on each request:
// changing a handicap or a rule never needs a migration of stored points.

interface Member extends Joueur {
  joinDate: string;
}

export interface Day {
  date: string;
  season: Season | undefined;
  closed: boolean; // no longer playable: a missing word is now a MISS
  members: Array<number>;
  started: Set<number>;
  points: Map<number, DayPoints>;
}

function members(ctx: Contexte, groupId: number): Array<Member> {
  const lines = ctx.bdd
    .prepare(
      `SELECT j.id, j.pseudo, j.couleur, m.rejoint_le AS rejointLe FROM membres m JOIN joueurs j ON j.id = m.joueur_id
       WHERE m.groupe_id = ? ORDER BY m.rejoint_le, j.id`
    )
    .all(groupId) as Array<Joueur & { rejointLe: number }>;
  return lines.map((line) => ({ id: line.id, pseudo: line.pseudo, couleur: line.couleur, joinDate: dateLocale(line.rejointLe, ctx.fuseau) }));
}

function games(ctx: Contexte, playerIds: Array<number>, from: string, to: string): Map<string, Map<number, { start: number; end: number | null }>> {
  const byDate = new Map<string, Map<number, { start: number; end: number | null }>>();
  if (playerIds.length === 0) return byDate;
  const lines = ctx.bdd
    .prepare(`SELECT joueur_id, date, debut, fin FROM parties WHERE date >= ? AND date <= ? AND joueur_id IN (${playerIds.map(() => "?").join(",")})`)
    .all(from, to, ...playerIds) as Array<{ joueur_id: number; date: string; debut: number; fin: number | null }>;
  for (const line of lines) {
    if (!byDate.has(line.date)) byDate.set(line.date, new Map());
    (byDate.get(line.date) as Map<number, { start: number; end: number | null }>).set(line.joueur_id, { start: line.debut, end: line.fin });
  }
  return byDate;
}

// Every day from `from` to `to` (both included). The computation starts at the beginning of the season of `from`,
// because a floating handicap depends on the previous days of the season.
export function computeDays(ctx: Contexte, groupId: number, from: string, to: string): Array<Day> {
  const seasons = listSeasons(ctx, groupId);
  const firstSeason = seasonOn(seasons, from);
  const start = firstSeason && firstSeason.start < from ? firstSeason.start : from;
  const all = members(ctx, groupId);
  const allGames = games(
    ctx,
    all.map((member) => member.id),
    start,
    to
  );
  const fixed = new Map<number, Map<number, number>>();
  // Floating handicap history per season and player: base points of the days played, and the group's average base
  const history = new Map<string, Array<{ playerBase: number; groupAverage: number }>>();

  const days: Array<Day> = [];
  for (let date = start; date <= to; date = decalerDate(date, 1)) {
    const season = seasonOn(seasons, date);
    const present = all.filter((member) => member.joinDate <= date).map((member) => member.id);
    const dayGames = allGames.get(date) ?? new Map();
    const times = new Map<number, number>();
    for (const [playerId, game] of dayGames) if (game.end !== null && present.includes(playerId)) times.set(playerId, game.end - game.start);

    let handicapOf = (_playerId: number) => 0;
    if (season?.handicapMode === "fixe") {
      if (!fixed.has(season.id)) fixed.set(season.id, fixedHandicaps(ctx, season.id));
      const values = fixed.get(season.id) as Map<number, number>;
      handicapOf = (playerId) => values.get(playerId) ?? 0;
    } else if (season?.handicapMode === "flottant") {
      handicapOf = (playerId) => floatingHandicap(history.get(`${season.id}:${playerId}`) ?? []);
    }

    const points = dailyPoints(present, times, handicapOf);
    const started = new Set([...dayGames.keys()].filter((playerId) => present.includes(playerId)));

    if (season?.handicapMode === "flottant" && present.length > 0) {
      const groupAverage = present.reduce((sum, playerId) => sum + (points.get(playerId) as DayPoints).base, 0) / present.length;
      for (const playerId of started) {
        const key = `${season.id}:${playerId}`;
        if (!history.has(key)) history.set(key, []);
        (history.get(key) as Array<{ playerBase: number; groupAverage: number }>).push({ playerBase: (points.get(playerId) as DayPoints).base, groupAverage });
      }
    }

    if (date >= from) days.push({ date, season, closed: !estJouable(ctx, date), members: present, started, points });
  }
  return days;
}

// Handicap a player has today in the current season (shown in the ranking and on the profile)
export function currentHandicap(ctx: Contexte, groupId: number, playerId: number): number {
  const today = aujourdhui(ctx);
  return computeDays(ctx, groupId, today, today)[0]?.points.get(playerId)?.playerHandicap ?? 0;
}

export interface StandingRow extends Joueur {
  rank: number;
  points: number;
  days: number; // days counted for this player (member of the tournament, word visible)
  played: number;
  found: number;
  wins: number;
  miss: number;
  averagePerDay: number | null;
  averagePerPlayedDay: number | null;
  averageTime: number | null;
  medianTime: number | null;
  bestTime: number | null;
  handicap: number;
  seasonsWon?: number;
}

// Ranking over the days between `from` and `to`, as the requester may see them:
// today's and yesterday's grids only count once the requester has found their word (no spoilers).
export function standings(ctx: Contexte, groupId: number, requesterId: number, from: string, to: string): Array<StandingRow> {
  const today = aujourdhui(ctx);
  const last = to < today ? to : today;
  const days = from <= last ? computeDays(ctx, groupId, from, last).filter((day) => motVisible(ctx, requesterId, day.date)) : [];
  const handicaps = computeDays(ctx, groupId, today, today)[0]?.points;

  const rows: Array<StandingRow> = members(ctx, groupId).map((member) => {
    const mine = days.filter((day) => day.members.includes(member.id));
    const dayPoints = mine.map((day) => day.points.get(member.id) as DayPoints);
    const times = dayPoints.filter((points) => points.found).map((points) => points.timeMs as number);
    const total = dayPoints.reduce((sum, points) => sum + points.points, 0);
    const played = mine.filter((day) => day.started.has(member.id)).length;
    return {
      id: member.id,
      pseudo: member.pseudo,
      couleur: member.couleur,
      rank: 0,
      points: round2(total),
      days: mine.length,
      played,
      found: times.length,
      wins: dayPoints.filter((points) => points.rank === 1).length,
      miss: mine.filter((day) => day.closed && !(day.points.get(member.id) as DayPoints).found).length,
      averagePerDay: mine.length > 0 ? round2(total / mine.length) : null,
      averagePerPlayedDay: played > 0 ? round2(total / played) : null,
      averageTime: times.length > 0 ? times.reduce((sum, time) => sum + time, 0) / times.length : null,
      medianTime: median(times),
      bestTime: times.length > 0 ? Math.min(...times) : null,
      handicap: handicaps?.get(member.id)?.playerHandicap ?? 0,
    };
  });

  rows.sort((a, b) => b.points - a.points || b.wins - a.wins || a.pseudo.localeCompare(b.pseudo));
  rows.forEach((row) => (row.rank = 1 + rows.filter((other) => other.points > row.points).length));
  return rows;
}

// Winners of the finished seasons (ties share the title)
export function seasonWinners(ctx: Contexte, groupId: number, requesterId: number): Map<number, Array<number>> {
  const today = aujourdhui(ctx);
  const winners = new Map<number, Array<number>>();
  for (const season of listSeasons(ctx, groupId).filter((candidate) => candidate.end <= today)) {
    const rows = standings(ctx, groupId, requesterId, season.start, decalerDate(season.end, -1)).filter((row) => row.days > 0);
    if (rows.length > 0 && rows[0].points > 0) winners.set(season.id, rows.filter((row) => row.rank === 1).map((row) => row.id));
  }
  return winners;
}

// First day of the tournament's history: the first game of one of its members, or today
export function firstDay(ctx: Contexte, groupId: number): string {
  const line = ctx.bdd
    .prepare(`SELECT MIN(p.date) AS premier FROM parties p JOIN membres m ON m.joueur_id = p.joueur_id WHERE m.groupe_id = ?`)
    .get(groupId) as { premier: string | null };
  const seasons = listSeasons(ctx, groupId);
  const candidates = [line.premier, seasons[0]?.start, aujourdhui(ctx)].filter((date): date is string => date !== null && date !== undefined);
  return candidates.sort()[0];
}
