/**
 * One way of writing a stretch of time across the UI: "under 1 min", "14 min", "1 h 12 min", "2 h".
 * Used for time left (HUD, phone band, start screen, outline) and the time spent in a sitting.
 */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 min';
  if (ms < 60_000) return 'under 1 min';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "14 min left", "1 h 12 min left", "under 1 min left" */
export function formatLeft(ms: number): string {
  return `${formatSpan(ms)} left`;
}
