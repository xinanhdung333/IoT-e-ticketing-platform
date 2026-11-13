// Shared by ticket-service (enforcement) and qr-service (validation). Keep both copies identical.
// A schedule is a list of weekly windows in a time zone, e.g. Mon/Wed/Fri 06:00-22:00:
//   { "tz": "Asia/Ho_Chi_Minh", "windows": [{ "days": [1, 3, 5], "from": "06:00", "to": "22:00" }] }
// days use ISO numbering (1 = Monday ... 7 = Sunday); omit days for every day. from > to spans midnight.

export type ScheduleWindow = { days?: number[]; from: string; to: string };
export type Schedule = { tz?: string; windows: ScheduleWindow[] };

export const DEFAULT_TZ = "Asia/Ho_Chi_Minh";
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Returns a clean schedule, null for "no restriction", or throws an Error with a readable message. */
export function parseSchedule(input: unknown): Schedule | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("schedule must be an object { tz, windows }");
  const raw = input as { tz?: unknown; windows?: unknown };
  const tz = raw.tz === undefined ? DEFAULT_TZ : raw.tz;
  if (typeof tz !== "string") throw new Error("schedule.tz must be an IANA time zone");
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { throw new Error(`Unknown time zone: ${tz}`); }
  if (!Array.isArray(raw.windows) || raw.windows.length < 1 || raw.windows.length > 50) throw new Error("schedule.windows must contain 1-50 windows");
  const windows = raw.windows.map((w, i) => {
    const win = w as { days?: unknown; from?: unknown; to?: unknown };
    if (typeof win.from !== "string" || !TIME.test(win.from) || typeof win.to !== "string" || !TIME.test(win.to)) throw new Error(`windows[${i}] needs from/to as HH:MM`);
    if (win.from === win.to) throw new Error(`windows[${i}] from and to must differ`);
    let days: number[] | undefined;
    if (win.days !== undefined) {
      if (!Array.isArray(win.days) || !win.days.length || win.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) throw new Error(`windows[${i}].days must be numbers 1 (Mon) to 7 (Sun)`);
      days = Array.from(new Set(win.days as number[])).sort();
    }
    return { ...(days ? { days } : {}), from: win.from, to: win.to };
  });
  return { tz, windows };
}

function localParts(at: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: WEEKDAY[get("weekday")] ?? 1, time: `${get("hour").padStart(2, "0")}:${get("minute")}` };
}

/** true when `at` falls inside any window. A missing/invalid schedule never blocks. */
export function inSchedule(input: unknown, at = new Date()): boolean {
  let schedule: Schedule | null;
  try { schedule = parseSchedule(input); } catch { return true; }
  if (!schedule) return true;
  const { day, time } = localParts(at, schedule.tz ?? DEFAULT_TZ);
  const prev = day === 1 ? 7 : day - 1;
  return schedule.windows.some((w) => {
    const has = (d: number) => !w.days || w.days.includes(d);
    if (w.from < w.to) return has(day) && time >= w.from && time < w.to;
    // Overnight window, e.g. 22:00-06:00: the evening part belongs to `day`, the morning part to the day before.
    return (has(day) && time >= w.from) || (has(prev) && time < w.to);
  });
}
