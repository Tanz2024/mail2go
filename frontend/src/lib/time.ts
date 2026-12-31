import { format, formatDistanceToNowStrict, isToday, isYesterday } from "date-fns";

export function ago(iso: string): string {
  return `${formatDistanceToNowStrict(new Date(iso))} ago`;
}

export function when(iso: string): string {
  const d = new Date(iso);
  if (isToday(d)) return `Today, ${format(d, "h:mm a")}`;
  if (isYesterday(d)) return `Yesterday, ${format(d, "h:mm a")}`;
  return format(d, "d MMM, h:mm a");
}

export function isSameDayAsToday(iso?: string) {
  return !!iso && isToday(new Date(iso));
}

export function daysSince(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 864e5;
}
