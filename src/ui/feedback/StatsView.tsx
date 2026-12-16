/**
 * Reading statistics block (words today / this week / this month / total and a speed
 * trend). Placeholder from the settings stream: the feedback stream owns this file and
 * replaces it; All settings and the popup already mount it.
 */
export interface StatsViewProps {
  /** 'settings': bottom of All settings; 'popup': the popup */
  variant?: 'settings' | 'popup';
}

export function StatsView(_props: StatsViewProps) {
  return null;
}
