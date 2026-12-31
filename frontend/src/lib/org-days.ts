import { organization } from "./organization";

/** Calendar days in the organisation's time zone, for date filters. */
const offsetMs = (at: Date, timeZone: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
};

/** The day (YYYY-MM-DD) it is there at this moment. */
export const orgDay = (at: Date, timeZone = organization().timeZone) => new Date(at.getTime() + offsetMs(at, timeZone)).toISOString().slice(0, 10);

/** First moment of that day. The offset is looked up twice so days on which the clocks change are right too. */
export function orgDayStart(day: string, timeZone = organization().timeZone): Date {
  const wall = Date.parse(`${day}T00:00:00Z`);
  const guess = wall - offsetMs(new Date(wall), timeZone);
  return new Date(wall - offsetMs(new Date(guess), timeZone));
}

/** Last millisecond of that day. */
export const orgDayEnd = (day: string, timeZone = organization().timeZone) => new Date(orgDayStart(new Date(Date.parse(`${day}T00:00:00Z`) + 864e5).toISOString().slice(0, 10), timeZone).getTime() - 1);
