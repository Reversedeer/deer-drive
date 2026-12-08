const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function beijingClock(date) {
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString();
}

export const beijingDay = date => beijingClock(date).slice(0, 10);

export function beijingTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return `${beijingClock(date).slice(0, -1)}+08:00`;
}
