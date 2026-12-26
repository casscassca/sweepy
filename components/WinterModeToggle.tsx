"use client";
import { useEffect, useState } from "react";
import { Snowflake } from "lucide-react";
import type { WinterModeInfo } from "@/components/WinterModeBadge";

/**
 * Settings toggle for winter mode. Winter mode lives in Home Assistant, so
 * flipping the switch only opens a confirmation modal; nothing changes until
 * the user confirms, and the stored state only changes if Home Assistant accepts it.
 */
export default function WinterModeToggle({ info, onChanged }: { info: WinterModeInfo | null; onChanged: (next: WinterModeInfo) => void }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pending === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) setPending(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, saving]);

  const on = info?.on === true;
  const known = info !== null && info.on !== null;

  function ask() {
    if (!known || saving) return;
    setError(null);
    setPending(!on);
  }

  async function confirm() {
    if (pending === null) return;
    const want = pending;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/winter-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on: want }),
      });
      const data = (await res.json().catch(() => null)) as (WinterModeInfo & { error?: string }) | null;
      if (!res.ok) {
        setError(data?.error ? "Winter mode was not changed. " + data.error : "Winter mode was not changed. Home Assistant did not accept it.");
        setPending(null);
        return;
      }
      if (data && typeof data === "object" && "source" in data) onChanged(data);
      setPending(null);
    } catch {
      setError("Winter mode was not changed. Sweepy could not be reached.");
      setPending(null);
    } finally {
      setSaving(false);
    }
  }

  const detail = !info
    ? "Checking Home Assistant…"
    : info.on === null
      ? "Not read from Home Assistant yet" + (info.error ? " · " + info.error : "")
      : info.source === "last-known"
        ? "Home Assistant unreachable — showing last known state"
        : "Lives in Home Assistant (" + info.entity + ")";

  return (
    <div className="p-5 rounded-2xl mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium flex items-center gap-1.5"><Snowflake size={14} /> Winter mode</p>
          <p className="text-xs mt-0.5" style={{ color: "var(--text3)" }}>{detail}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Winter mode"
          disabled={!known || saving}
          onClick={ask}
          className="relative shrink-0 rounded-full transition-colors disabled:opacity-50"
          style={{
            width: 46,
            height: 26,
            background: on ? "var(--accent)" : "var(--surface2)",
            border: "1px solid " + (on ? "var(--accent)" : "var(--border)"),
          }}
        >
          <span
            className="absolute rounded-full transition-all"
            style={{
              width: 20,
              height: 20,
              top: 2,
              left: on ? 22 : 2,
              background: on ? "white" : "var(--text3)",
            }}
          />
        </button>
      </div>
      {known && (
        <p className="text-xs mt-2" style={{ color: "var(--text3)" }}>
          {on ? "On" : "Off"} · also controls the Elawn mower and winter-only chores
        </p>
      )}
      {error && <p className="text-xs mt-2" role="alert" style={{ color: "var(--red)" }}>{error}</p>}

      {pending !== null && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          style={{ background: "rgba(0,0,0,0.4)" }}
          onClick={() => { if (!saving) setPending(null); }}
        >
          <div
            className="w-full max-w-md rounded-t-2xl sm:rounded-2xl p-5"
            style={{ background: "var(--surface)", boxShadow: "var(--shadow)" }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="winter-mode-confirm-title"
            aria-describedby="winter-mode-confirm-text"
          >
            <h2 id="winter-mode-confirm-title" className="font-semibold text-lg mb-2">
              Turn winter mode {pending ? "on" : "off"}?
            </h2>
            <p id="winter-mode-confirm-text" className="text-sm" style={{ color: "var(--text2)" }}>
              Winter mode lives in Home Assistant, and changing it affects more than just Sweepy.
              It also {pending ? "pauses" : "un-pauses"} the Elawn mower and controls which winter-only
              and not-in-winter chores show up in Sweepy.
            </p>
            <div className="flex gap-2 pt-4 justify-end">
              <button
                type="button"
                autoFocus
                disabled={saving}
                onClick={() => setPending(null)}
                className="px-4 py-2 rounded-xl text-sm font-medium"
                style={{ color: "var(--text2)", border: "1px solid var(--border)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => { void confirm(); }}
                className="px-4 py-2 rounded-xl text-sm font-medium text-white disabled:opacity-60"
                style={{ background: "var(--accent)" }}
              >
                {saving ? "Changing…" : pending ? "Turn on" : "Turn off"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
