"use client";
import { useEffect, useState } from "react";
import { Snowflake } from "lucide-react";
import { loadJson } from "@/lib/api-cache";

export type WinterModeInfo = {
  on: boolean | null;
  entity: string;
  source: "home-assistant" | "last-known" | "unknown";
  changedAt: string | null;
  updatedAt: string | null;
  error: string | null;
};

export function useWinterMode() {
  const [info, setInfo] = useState<WinterModeInfo | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => loadJson<WinterModeInfo | null>("/api/winter-mode", null, (data) => {
      if (alive && data && typeof data === "object" && "source" in data) setInfo(data);
    });
    void load();
    const timer = setInterval(() => { void load(); }, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return info;
}

function when(iso: string | null) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Current winter mode, read from the Home Assistant toggle. */
export default function WinterModeBadge({ info, showDetail = false }: { info: WinterModeInfo | null; showDetail?: boolean }) {
  if (!info) return null;
  const label = info.on === null ? "Winter mode unknown" : info.on ? "Winter mode on" : "Winter mode off";
  const stale = info.source !== "home-assistant";
  const detail = info.source === "last-known"
    ? "Home Assistant unreachable — using last known state" + (info.updatedAt ? " from " + when(info.updatedAt) : "")
    : info.source === "unknown"
      ? "Not read from Home Assistant yet"
      : "Follows " + info.entity + (info.changedAt ? " · changed " + when(info.changedAt) : "");
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-lg"
      style={{
        background: info.on ? "var(--accent)" : "var(--surface2)",
        color: info.on ? "white" : "var(--text3)",
        border: "1px solid " + (info.on ? "var(--accent)" : "var(--border)"),
      }}
      title={detail}
    >
      <Snowflake size={12} />
      {label}
      {stale && <span style={{ opacity: 0.8 }}>· {info.source === "last-known" ? "last known" : "unknown"}</span>}
      {showDetail && <span style={{ opacity: 0.8 }}>· {detail}</span>}
    </span>
  );
}
