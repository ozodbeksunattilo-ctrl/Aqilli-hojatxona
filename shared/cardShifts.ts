/**
 * Card-based alternating shift segmentation.
 *
 * When a business operates rotating shifts (e.g. Javoxir and Baxrom) where each
 * employee uses their own card(s) at the turnstile, calendar midnight splits a
 * single shift across two dates and mixes two employees on the handover day.
 *
 * Rule:
 *   • Swipes are grouped by card owner name (`cardNames[card_no] ?? card_no`).
 *   • Once another owner's card reaches `SHIFT_SWITCH_SWIPES` (5) total swipes
 *     since the current shift started (not necessarily consecutive), the shift
 *     switches to that new owner.
 *   • Those 5 swipes (and all subsequent swipes by the new owner) belong to the
 *     new shift on the handover calendar day.
 *   • The previous shift's swipes stay on its shift day; if the previous shift
 *     started on the same calendar day as the handover and the day before is
 *     free (or owned by the same person), it moves back to the previous day so
 *     both shifts stay cleanly separated.
 *   • For any day that has a confirmed shift owner, daily totals, hourly stats,
 *     and card stats show ONLY that shift owner's counts — never mixed.
 */
import { addDays } from '../electron/time.js';

export const SHIFT_SWITCH_SWIPES = 5;

export interface RawShiftEvent {
  id: number;
  day: string;
  hour: number;
  gender: 'male' | 'female';
  card_no: string | null;
  attribution: string;
  source: string;
}

interface InternalShift {
  owner: string;
  shiftDay: string;
  events: RawShiftEvent[];
}

export interface SegmentedCardDay {
  day: string;
  card_no: string;
  name: string;
  male: number;
  female: number;
  total: number;
}

export interface SegmentedDayTotal {
  day: string;
  male: number;
  female: number;
  unassigned: number;
  simulated: number;
  /** Shift owner name for this day, when determined by cards */
  owner: string | null;
}

export interface SegmentedHourStat {
  day: string;
  hour: number;
  male: number;
  female: number;
  unassigned: number;
  simulated: number;
}

export interface SegmentedResult {
  /** Per-day totals (only the winning shift owner's events for card-managed days) */
  dayTotals: SegmentedDayTotal[];
  /** Per-day, per-hour totals (matches dayTotals) */
  hourly: SegmentedHourStat[];
  /** Per-day, per-card totals (only the winning shift owner's cards for card-managed days) */
  cardDays: SegmentedCardDay[];
  /** Owner name currently assigned to each shift day */
  ownerByDay: Map<string, string>;
  /** Effective shift day for each event id included in a day summary */
  eventDayById: Map<number, string>;
  /** Currently active card shift (most recent shift owner) */
  currentShift: { owner: string; shiftDay: string } | null;
}

export function cardOwnerOf(cardNo: string, names: Record<string, string>): string {
  const clean = cardNo.trim().toUpperCase();
  return (names[clean] ?? names[cardNo] ?? clean).trim() || clean;
}

/**
 * Segments a chronologically ordered list of turnstile events into card-owner shifts.
 * Pure TypeScript, safe for both Electron main process and unit tests.
 */
export function segmentCardShifts(
  events: RawShiftEvent[],
  cardNames: Record<string, string>,
  switchAfter = SHIFT_SWITCH_SWIPES,
): SegmentedResult {
  const shifts: InternalShift[] = [];
  const pending = new Map<string, RawShiftEvent[]>();
  const nonCardEvents: RawShiftEvent[] = [];
  let current: InternalShift | null = null;

  const isDayTakenByOther = (day: string, owner: string) =>
    shifts.some((s) => s.shiftDay === day && s.owner !== owner);

  for (const ev of events) {
    if (!ev.card_no) {
      nonCardEvents.push(ev);
      continue;
    }
    const owner = cardOwnerOf(ev.card_no, cardNames);

    // First card event ever starts the first shift immediately.
    if (!current) {
      current = { owner, shiftDay: ev.day, events: [ev] };
      shifts.push(current);
      continue;
    }

    // Current shift owner keeps accumulating into the active shift, even past midnight.
    if (owner === current.owner) {
      current.events.push(ev);
      continue;
    }

    // Another card owner swiped: track total count since this shift began (not consecutive).
    const list: RawShiftEvent[] = pending.get(owner) ?? [];
    list.push(ev);
    pending.set(owner, list);

    if (list.length >= switchAfter) {
      const switchDay = ev.day;
      const prev: InternalShift = current;

      // If the previous shift was also sitting on the handover calendar day,
      // move it back to yesterday when yesterday is free (or owned by the same person).
      if (prev.shiftDay === switchDay) {
        const yesterday = addDays(switchDay, -1);
        if (!isDayTakenByOther(yesterday, prev.owner)) {
          prev.shiftDay = yesterday;
        }
      }

      // Start the new shift on the handover day with all `switchAfter` pending swipes.
      current = { owner, shiftDay: switchDay, events: [...list] };
      shifts.push(current);
      pending.clear();
    }
  }

  // Decide the single winning owner for each shift day (latest shift wins on a collision).
  const ownerByDay = new Map<string, string>();
  for (const s of shifts) {
    ownerByDay.set(s.shiftDay, s.owner);
  }

  // Collect events that belong to each day's winning owner (no mixing!).
  const effective: { ev: RawShiftEvent; day: string; owner: string | null }[] = [];

  for (const s of shifts) {
    if (ownerByDay.get(s.shiftDay) !== s.owner) continue;
    for (const ev of s.events) {
      effective.push({ ev, day: s.shiftDay, owner: s.owner });
    }
  }

  // Leftover pending swipes (< switchAfter) are only shown on days without a confirmed owner.
  for (const list of pending.values()) {
    for (const ev of list) {
      if (ownerByDay.has(ev.day)) continue;
      effective.push({ ev, day: ev.day, owner: cardOwnerOf(ev.card_no!, cardNames) });
    }
  }

  // Non-card events (USB adapter / simulator) keep their calendar day.
  for (const ev of nonCardEvents) {
    effective.push({ ev, day: ev.day, owner: null });
  }

  const dayMap = new Map<string, SegmentedDayTotal>();
  const hourMap = new Map<string, SegmentedHourStat>();
  const cardMap = new Map<string, SegmentedCardDay>();
  const eventDayById = new Map<number, string>();

  for (const { ev, day } of effective) {
    eventDayById.set(ev.id, day);
    const isMale = ev.gender === 'male' ? 1 : 0;
    const isFemale = ev.gender === 'female' ? 1 : 0;
    const isUnassigned = ev.attribution === 'unassigned' ? 1 : 0;
    const isSimulated = ev.source === 'simulated' ? 1 : 0;

    const dt = dayMap.get(day) ?? { day, male: 0, female: 0, unassigned: 0, simulated: 0, owner: ownerByDay.get(day) ?? null };
    dt.male += isMale;
    dt.female += isFemale;
    dt.unassigned += isUnassigned;
    dt.simulated += isSimulated;
    dayMap.set(day, dt);

    const hKey = `${day}|${ev.hour}`;
    const hs = hourMap.get(hKey) ?? { day, hour: ev.hour, male: 0, female: 0, unassigned: 0, simulated: 0 };
    hs.male += isMale;
    hs.female += isFemale;
    hs.unassigned += isUnassigned;
    hs.simulated += isSimulated;
    hourMap.set(hKey, hs);

    if (ev.card_no) {
      const card = ev.card_no.trim().toUpperCase();
      const name = cardOwnerOf(card, cardNames);
      const cKey = `${day}|${card}`;
      const cd = cardMap.get(cKey) ?? { day, card_no: card, name, male: 0, female: 0, total: 0 };
      cd.male += isMale;
      cd.female += isFemale;
      cd.total = cd.male + cd.female;
      cardMap.set(cKey, cd);
    }
  }

  return {
    dayTotals: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
    hourly: [...hourMap.values()].sort((a, b) => a.day.localeCompare(b.day) || a.hour - b.hour),
    cardDays: [...cardMap.values()].sort((a, b) => a.day.localeCompare(b.day) || b.total - a.total || a.name.localeCompare(b.name)),
    ownerByDay,
    eventDayById,
    currentShift: current ? { owner: current.owner, shiftDay: current.shiftDay } : null,
  };
}
