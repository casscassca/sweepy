-- An HA restart on 2026-12-26 reset input_boolean.elawn_winter_pause's last_changed,
-- and Sweepy stored that as the winter mode change time. Restore the real time
-- (2026-12-21T20:00:00.518Z) only if winter mode is still on and the stored time is on 2026-12-26 (UTC).
UPDATE "Settings"
SET "winterModeChangedAt" = TIMESTAMP '2026-12-21 20:00:00.518'
WHERE "winterModeOn" = true
  AND "winterModeChangedAt" >= TIMESTAMP '2026-12-26 00:00:00'
  AND "winterModeChangedAt" < TIMESTAMP '2026-12-27 00:00:00';
