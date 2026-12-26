-- The first restore (20261226150000) could be overwritten right after startup when the
-- Home Assistant websocket reported the toggle before the stored state had loaded.
-- That race is fixed now. Restore 2026-12-21T20:00:00.518Z again, only if winter mode is
-- still on and the stored time is exactly the 2026-12-26 HA restart time.
UPDATE "Settings"
SET "winterModeChangedAt" = TIMESTAMP '2026-12-21 20:00:00.518'
WHERE "winterModeOn" = true
  AND "winterModeChangedAt" = TIMESTAMP '2026-12-26 20:35:15.589';
