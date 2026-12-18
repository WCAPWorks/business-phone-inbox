import { DEFAULT_TIME_ZONE } from "@/lib/constants";
import { getEnv } from "@/lib/env";

export function appTimeZone() {
  try {
    return getEnv().APP_TIME_ZONE || DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

export function startOfDay(date: Date, timeZone = appTimeZone()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  const utcGuess = new Date(Date.UTC(year, month - 1, day, 12));
  const offset = tzOffsetMs(utcGuess, timeZone);
  return new Date(Date.UTC(year, month - 1, day) - offset);
}

function tzOffsetMs(date: Date, timeZone: string) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour === "24" ? "0" : map.hour),
    Number(map.minute),
    Number(map.second),
  );
  return asUtc - date.getTime();
}

function timeParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const period = (map.dayPeriod ?? "").replace(/\./g, "").toUpperCase();
  return `${map.hour}:${map.minute} ${period}`;
}

export function formatTime(date: Date, timeZone = appTimeZone()) {
  return timeParts(date, timeZone);
}

export function formatDateLabel(date: Date, timeZone = appTimeZone()) {
  const now = new Date();
  const day = calendarDay(date, timeZone);
  const today = calendarDay(now, timeZone);
  const yesterdayDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const yesterday = calendarDay(yesterdayDate, timeZone);
  if (day === today) return "Today";
  if (day === yesterday) return "Yesterday";
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(date);
}

export function formatInboxTime(date: Date, timeZone = appTimeZone()) {
  const now = new Date();
  const day = calendarDay(date, timeZone);
  const today = calendarDay(now, timeZone);
  if (day === today) {
    const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    return timeParts(date, timeZone);
  }
  const yesterdayDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (day === calendarDay(yesterdayDate, timeZone)) return "Yesterday";
  const diffDays = Math.floor((startOfDay(now, timeZone).getTime() - startOfDay(date, timeZone).getTime()) / 86_400_000);
  if (diffDays >= 0 && diffDays < 7) {
    return new Intl.DateTimeFormat("en-CA", { timeZone, weekday: "short" }).format(date);
  }
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(date);
}

export function formatRelativeInbox(date: Date, timeZone = appTimeZone()) {
  const now = new Date();
  const day = calendarDay(date, timeZone);
  const today = calendarDay(now, timeZone);
  if (day === today) return timeParts(date, timeZone);
  const yesterdayDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (day === calendarDay(yesterdayDate, timeZone)) return "Yesterday";
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(date);
}

export function calendarDay(date: Date, timeZone = appTimeZone()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function previewText(body: string, max = 80) {
  const compact = body.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max - 1)}…`;
}
