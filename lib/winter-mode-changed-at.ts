/**
 * Decide the changedAt to store after reading winter mode.
 * Home Assistant resets an entity's last_changed when it restarts, so a newer
 * last_changed with the same on/off value is not a real change: keep the stored time.
 * Only a different on/off value (or the very first reading) takes the new time.
 */
export function nextWinterChangedAt(
  prev: { on: boolean | null; changedAt: string | null },
  on: boolean,
  changedAt: string | null,
  now: string = new Date().toISOString(),
): string | null {
  if (prev.on !== null && prev.on === on && prev.changedAt) return prev.changedAt;
  if (changedAt) return changedAt;
  const flipped = prev.on !== null && prev.on !== on;
  if (flipped || !prev.changedAt) return now;
  return prev.changedAt;
}
