// Points of the day and handicaps: pure functions, no database (decisions in issues #4, #11, #12, #13).
//
// - Daily ranking by time, to the second: same second = same rank, the next ranks are skipped (1, 2, 3, 3, 5).
// - N = all league members that day. Rank r among the players who found the word:
//   base points = 1 − (r − 1) / (N − 1)  (N = 1 → 1). A MISS (not found, not played) = 0, no handicap.
// - Points = base + handicap, kept between 0 and 1.
// Times are kept to the millisecond for averages; only the ranking rounds them to the second.

export interface DayPoints {
  playerId: number;
  found: boolean;
  timeMs: number | null;
  rank: number | null;
  base: number;
  handicap: number; // applied to the points (0 for a MISS)
  playerHandicap: number; // the player's handicap that day, even without finding the word
  points: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// members: everyone in the league that day; times: finish time in ms of those who found the word
export function dailyPoints(members: Array<number>, times: Map<number, number>, handicapOf: (playerId: number) => number): Map<number, DayPoints> {
  const n = members.length;
  const seconds = (ms: number) => Math.floor(ms / 1000);
  const finishers = members.filter((id) => times.has(id)).sort((a, b) => (times.get(a) as number) - (times.get(b) as number));

  const result = new Map<number, DayPoints>();
  for (const playerId of members) {
    const timeMs = times.get(playerId);
    if (timeMs === undefined) {
      result.set(playerId, { playerId, found: false, timeMs: null, rank: null, base: 0, handicap: 0, playerHandicap: handicapOf(playerId), points: 0 });
      continue;
    }
    // Competition ranking: 1 + number of finishers strictly faster (to the second)
    const rank = 1 + finishers.filter((other) => seconds(times.get(other) as number) < seconds(timeMs)).length;
    const base = n <= 1 ? 1 : 1 - (rank - 1) / (n - 1);
    const handicap = handicapOf(playerId);
    result.set(playerId, { playerId, found: true, timeMs, rank, base, handicap, playerHandicap: handicap, points: clamp(base + handicap, 0, 1) });
  }
  return result;
}

// Floating handicap (#13): over the player's last 10 played days of the season, before the day it applies to.
// handicap = 0.5 × (group's average base points − player's average base points), between −0.2 and +0.2.
// A player who keeps winning gets a negative handicap, one who keeps losing a positive one.
export const FLOATING = { days: 10, factor: 0.5, max: 0.2 };

export function floatingHandicap(history: Array<{ playerBase: number; groupAverage: number }>): number {
  const recent = history.slice(-FLOATING.days);
  if (recent.length === 0) return 0;
  const mean = (values: Array<number>) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const gap = mean(recent.map((day) => day.groupAverage)) - mean(recent.map((day) => day.playerBase));
  return round2(clamp(FLOATING.factor * gap, -FLOATING.max, FLOATING.max));
}

export function median(values: Array<number>): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Seasons follow calendar months: the end date is excluded (a season from 2027-01-01 for 4 months ends on 2027-05-01)
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const total = year * 12 + (month - 1) + months;
  const newYear = Math.floor(total / 12);
  const newMonth = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(newYear, newMonth, 0)).getUTCDate();
  return `${newYear}-${String(newMonth).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}
