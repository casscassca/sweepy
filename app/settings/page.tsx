"use client";
import { useWinterMode, type WinterModeInfo } from "@/components/WinterModeBadge";
import WinterModeToggle from "@/components/WinterModeToggle";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Moon, ScrollText, Sun } from "lucide-react";
import { format } from "date-fns";
import { backupIsStale } from "@/lib/backup";
import { loadJson } from "@/lib/api-cache";

type LoadWeek = { needPts: number; capPts: number; needTasks: number; capTasks: number; typicalPts?: number };
type LoadStatus = {
  taskCount: number;
  week: LoadWeek;
  catchUp?: { pts: number; tasks: number; days?: number | null };
};

type HaPerson = { name: string; target: string; resolved: string | null; ok: boolean; hint: string | null };
type HaLog = { id: string; createdAt: string; kind: string; ok: boolean; userName: string; summary: string; detail: string };
type HaMqttStatus = {
  configured: boolean;
  connected: boolean;
  lastError: string | null;
  lastSyncAt: string | null;
  url: string | null;
  missing?: string[];
};
type HaStatus = {
  configured: boolean;
  url: string | null;
  reachable: boolean;
  listening?: boolean;
  lastEventAt?: string | null;
  listenError?: string | null;
  listenPhase?: string | null;
  error: string | null;
  services: string[];
  entities: string[];
  people: HaPerson[];
  log: HaLog[];
  mqtt?: HaMqttStatus;
};

export default function SettingsPage() {
  const polledWinterInfo = useWinterMode();
  const [winterOverride, setWinterOverride] = useState<{ info: WinterModeInfo; polled: WinterModeInfo | null } | null>(null);
  // After a confirmed change, show what Home Assistant reported until the next poll.
  const winterInfo = winterOverride && winterOverride.polled === polledWinterInfo ? winterOverride.info : polledWinterInfo;
  const [webhookUrl, setWebhookUrl] = useState("");
  const [darkMode, setDarkMode] = useState(false);
  const [ha, setHa] = useState<HaStatus | null>(null);
  const [openLogId, setOpenLogId] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [showHaDetails, setShowHaDetails] = useState(false);
  const [showHow, setShowHow] = useState(false);
  const [load, setLoad] = useState<LoadStatus | null>(null);
  const [backupAt, setBackupAt] = useState<string | null>(null);
  const [backupLoaded, setBackupLoaded] = useState(false);
  const [cleanerCodeInput, setCleanerCodeInput] = useState("");
  const [cleanerLink, setCleanerLink] = useState("");
  const [cleanerMsg, setCleanerMsg] = useState("");

  useEffect(() => {
    setWebhookUrl(`${window.location.origin}/api/ha-webhook`);
    setCleanerLink(`${window.location.origin}/clean`);
    setDarkMode(document.documentElement.getAttribute("data-theme") === "dark");
    fetch("/api/ha-status")
      .then((res) => res.ok ? res.json() : null)
      .then(setHa)
      .catch(() => setHa(null));
    void loadJson<LoadStatus | null>("/api/load", null, (data) => setLoad(data?.week ? data : null));
    void loadJson<{ backupAt?: string | null; cleanerCode?: string }>("/api/settings", {}, (s) => {
      setBackupAt(s.backupAt ?? null);
      setCleanerCodeInput(s.cleanerCode ?? "");
      setBackupLoaded(true);
    });
  }, []);

  function toggleDark() {
    const next = !darkMode;
    setDarkMode(next);
    if (next) {
      document.documentElement.setAttribute("data-theme", "dark");
      localStorage.setItem("theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
      localStorage.setItem("theme", "light");
    }
  }

  return (
    <div className="max-w-lg">
      <div className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm mt-1" style={{ color: "var(--text2)" }}>Appearance and Home Assistant</p>
      </div>

      <WinterModeToggle
        info={winterInfo}
        onChanged={(next) => setWinterOverride({ info: next, polled: polledWinterInfo })}
      />

      <div className="p-5 rounded-2xl mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}>
        <h2 className="font-medium mb-4">Appearance</h2>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium">Dark mode</p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text3)" }}>Saved in your browser</p>
          </div>
          <button
            onClick={toggleDark}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-medium transition-all"
            style={{
              background: darkMode ? "var(--accent-dim)" : "var(--surface2)",
              color: darkMode ? "var(--accent)" : "var(--text2)",
              border: "1px solid var(--border)",
            }}
          >
            {darkMode ? <Moon size={14} /> : <Sun size={14} />}
            {darkMode ? "Dark" : "Light"}
          </button>
        </div>
        {load && <WorkloadCard load={load} />}
      </div>

      <div className="p-5 rounded-2xl mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}>
        <h2 className="font-medium mb-1">Cleaner</h2>
        <p className="text-sm mb-3" style={{ color: "var(--text2)" }}>
          Send this link. The code works from anywhere, and their phone remembers it.
        </p>
        <p className="text-sm font-mono break-all mb-3" style={{ color: "var(--text)" }}>{cleanerLink}</p>
        <form
          className="flex gap-2 items-center"
          onSubmit={async (e) => {
            e.preventDefault();
            setCleanerMsg("");
            const res = await fetch("/api/settings", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ cleanerCode: cleanerCodeInput }),
            });
            if (!res.ok) {
              setCleanerMsg("Use a 4-digit code, or leave it blank to turn the page off");
              return;
            }
            setCleanerMsg(cleanerCodeInput ? "Saved" : "Turned off");
          }}
        >
          <input
            inputMode="numeric"
            maxLength={4}
            value={cleanerCodeInput}
            onChange={(e) => setCleanerCodeInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
            placeholder="4-digit code"
            aria-label="Cleaner code"
            className="w-32"
          />
          <button type="submit" className="px-3.5 py-2 rounded-xl text-sm font-medium text-white" style={{ background: "var(--accent)" }}>
            Save
          </button>
        </form>
        {cleanerMsg && <p className="text-xs mt-2" style={{ color: "var(--text3)" }}>{cleanerMsg}</p>}
      </div>

      <div className="p-5 rounded-2xl mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}>
        <h2 className="font-medium mb-2">Backup</h2>
        <p className="text-sm" style={{ color: backupLoaded && backupIsStale(backupAt) ? "var(--red)" : "var(--text2)" }}>
          {!backupLoaded
            ? "Checking…"
            : backupAt
              ? `Last backup ${format(new Date(backupAt), "EEEE, MMM d 'at' h:mm a")}`
              : "No backup yet"}
        </p>
        <p className="text-xs mt-1" style={{ color: "var(--text3)" }}>
          Daily copy to Google Drive, in backups/sweepy. The last 30 days are kept.
        </p>
      </div>

      <div className="p-5 rounded-2xl space-y-3 mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}>
        <h2 className="font-medium">Home Assistant</h2>
        {ha ? (
          <div className="space-y-1">
            <p className="text-sm" style={{ color: ha.reachable ? "var(--green)" : "var(--red)" }}>
              {ha.reachable ? `Connected to ${ha.url}` : ha.error ?? "Not connected"}
            </p>
            <p className="text-sm" style={{ color: ha.listening ? "var(--green)" : ha.listenError ? "var(--red)" : "var(--text3)" }}>
              {ha.listening
                ? "Listening for Done / Tomorrow / Delay taps"
                : ha.listenError
                  ?? (ha.listenPhase === "connecting"
                    ? "Connecting to Home Assistant…"
                    : "Not listening for button taps yet")}
            </p>
            <p className="text-sm" style={{ color: ha.mqtt?.connected ? "var(--green)" : ha.mqtt?.lastError ? "var(--red)" : "var(--text3)" }}>
              {mqttStatusLine(ha.mqtt)}
            </p>
          </div>
        ) : (
          <p className="text-sm" style={{ color: "var(--text3)" }}>Checking connection…</p>
        )}

        {ha && ha.people.length > 0 && (
          <ul className="space-y-1.5 pt-1">
            {ha.people.map((p) => (
              <li key={p.name} className="text-sm">
                <span className="font-medium">{p.name}</span>
                <span className="text-xs font-mono ml-2" style={{ color: p.ok ? "var(--text2)" : "var(--red)" }}>
                  {p.target || "—"}
                  {p.resolved && p.resolved !== p.target ? ` → ${p.resolved}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}

        <button
          type="button"
          onClick={() => setShowLog((v) => !v)}
          className="flex items-center gap-1.5 text-sm font-medium pt-1"
          style={{ color: "var(--text2)" }}
        >
          {showLog ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          HA log
          {ha && ha.log.length > 0 && (
            <span className="text-xs font-normal" style={{ color: "var(--text3)" }}>{ha.log.length}</span>
          )}
        </button>
        {showLog && (
          !ha || ha.log.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--text3)" }}>Nothing yet. Bell on People and Done / Tomorrow / Delay taps show up here.</p>
          ) : (
            <ul className="space-y-2">
              {ha.log.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => setOpenLogId(openLogId === row.id ? null : row.id)}
                    className="w-full text-left"
                  >
                    <div className="flex items-start gap-2">
                      <span className="text-xs font-mono shrink-0 mt-0.5" style={{ color: "var(--text3)" }}>
                        {format(new Date(row.createdAt), "HH:mm")}
                      </span>
                      <span className="text-sm min-w-0" style={{ color: row.ok ? "var(--text)" : "var(--red)" }}>
                        {row.summary}
                      </span>
                    </div>
                  </button>
                  {openLogId === row.id && row.detail && (
                    <pre className="mt-1.5 ml-10 text-xs font-mono whitespace-pre-wrap break-all px-3 py-2 rounded-xl" style={{ background: "var(--surface2)", color: "var(--text2)" }}>
                      {row.detail}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )
        )}

        <button
          type="button"
          onClick={() => setShowHaDetails((v) => !v)}
          className="flex items-center gap-1.5 text-sm font-medium"
          style={{ color: "var(--text2)" }}
        >
          {showHaDetails ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          Connection details
        </button>
        {showHaDetails && (
          <div className="space-y-3">
            <p className="text-sm" style={{ color: "var(--text2)" }}>
              The house connection is <code className="text-xs">HA_URL</code> and <code className="text-xs">HA_TOKEN</code> in the Pi <code className="text-xs">.env</code>, one token for everyone.
              Sweepy listens for the notification buttons on that connection, so you do not need a Home Assistant automation for Done / Tomorrow / Delay.
            </p>
            <p className="text-sm" style={{ color: "var(--text2)" }}>
              Chore sensors use the same Mosquitto broker as Zigbee. Set <code className="text-xs">MQTT_URL</code> in that container <code className="text-xs">.env</code> (read when Sweepy starts, not when the image is built). Optional: <code className="text-xs">MQTT_USER</code>, <code className="text-xs">MQTT_PASSWORD</code>, <code className="text-xs">MQTT_DISCOVERY_PREFIX</code> (default homeassistant), <code className="text-xs">MQTT_BASE</code> (default sweepy). If this page says MQTT_URL is not set, the running container does not have it — old Sweepy devices can still sit in Home Assistant from an earlier publish.
            </p>
            {ha && ha.services.length > 0 && (
              <div>
                <p className="text-xs mb-1.5" style={{ color: "var(--text3)" }}>Notify services HA will accept</p>
                <ul className="space-y-1">
                  {ha.services.map((s) => (
                    <li key={s} className="text-xs font-mono" style={{ color: "var(--text2)" }}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs" style={{ color: "var(--text3)" }}>
              Optional backup webhook if the live listener is down: <span className="font-mono">{webhookUrl || "/api/ha-webhook"}</span>
            </p>
          </div>
        )}
      </div>

      <Link
        href="/history"
        className="flex items-center gap-3 p-5 rounded-2xl mb-4"
        style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}
      >
        <span
          className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
          style={{ background: "var(--accent-dim)", color: "var(--accent)" }}
        >
          <ScrollText size={16} />
        </span>
        <div className="flex-1 min-w-0">
          <p className="font-medium">Completion history</p>
          <p className="text-xs mt-0.5" style={{ color: "var(--text3)" }}>A timeline of everything that’s been checked off</p>
        </div>
      </Link>

      <div className="p-5 rounded-2xl" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow)" }}>
        <button
          type="button"
          onClick={() => setShowHow((v) => !v)}
          className="flex items-center gap-1.5 font-medium w-full text-left"
        >
          {showHow ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          How it works
        </button>
        {showHow && (
          <ul className="space-y-2 mt-3">
            {[
              "At midnight, auto-picks are refreshed for the next few weeks so dirtier and important chores float up. Pins and one-offs stay put. Something you moved by hand stays unless pins or important chores already fill that day",
              "At each person's notify time, one push notification fires per task with Done, Tomorrow, and Delay. The bell on People clears their phone first, then resends from today's list",
              "If they set a resend time, leftover banners are wiped at that time and any still-open chores go out again",
              "Done checks it off today. Tomorrow moves it to the next day. Delay clears the banner and brings that chore's notification back 3 hours later",
              "Tasks can be checked off or deferred in the Today and Upcoming views too",
              "Pins, one-offs, and important chores stay even when that goes over someone's daily max, and unfinished important chores keep stacking until they're done. A chore that only falls on certain days, like the bins, comes back the next week instead of following you every day. Anything you moved by hand beats ordinary chores, but slides forward when pins or important chores already fill the day. Ordinary chores never go over the max",
            ].map((line) => (
              <li key={line} className="flex gap-2.5 text-sm" style={{ color: "var(--text2)" }}>
                <span style={{ color: "var(--accent-light)", marginTop: "2px" }}>·</span>
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function mqttStatusLine(mqtt: HaMqttStatus | undefined) {
  if (!mqtt) return "MQTT status unavailable";
  if (mqtt.connected && mqtt.url) return `Publishing rooms and chores to ${mqtt.url}`;
  if (mqtt.lastError) return mqtt.lastError;
  if (!mqtt.configured) return "MQTT_URL is not set in the container environment";
  return "MQTT_URL is set but the broker is not connected";
}

function fmt(n: number) {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function WorkloadCard({ load }: { load: LoadStatus }) {
  const typicalPts = load.week.typicalPts ?? load.week.capPts;
  const gap = load.week.needPts - typicalPts;
  const behind = gap > 0.05;
  const catchUpPts = load.catchUp?.pts ?? 0;
  const catchUpTasks = load.catchUp?.tasks ?? 0;
  const dirty = catchUpPts > 0.05;
  const scale = Math.max(load.week.needPts, load.week.capPts, 1);
  const slack = typicalPts - load.week.needPts;
  const headline = behind
    ? `Typical mix is ${fmt(gap)} pts short each week`
    : slack > 0.05
      ? `${fmt(slack)} pts of slack each week at a typical mix`
      : "Typical mix covers the catalog";
  const pace = !dirty
    ? null
    : load.catchUp?.days != null
      ? `About ${fmt(load.catchUp.days)} days at a typical mix`
      : "Typical days are used staying current, so overdue work sits";

  return (
    <div className="mt-5 pt-5" style={{ borderTop: "1px solid var(--border)" }}>
      <div className="flex items-start justify-between gap-3 mb-1">
        <h3 className="font-medium">Workload</h3>
        <Link href="/users" className="text-xs shrink-0" style={{ color: "var(--accent)" }}>
          Edit caps
        </Link>
      </div>
      <p className="text-sm font-medium mb-4" style={{ color: behind ? "var(--red)" : "var(--green)" }}>
        {headline}
      </p>

      <div className="relative h-2 rounded-full mb-3" style={{ background: "var(--surface2)" }}>
        <div
          className="h-full rounded-full"
          style={{
            width: `${Math.min(100, (load.week.needPts / scale) * 100)}%`,
            background: behind ? "var(--red)" : "var(--green)",
          }}
        />
        <div
          className="absolute top-0 bottom-0 w-0.5 rounded-full"
          title="Combined weekly cap"
          style={{
            left: `${Math.min(100, (load.week.capPts / scale) * 100)}%`,
            background: "var(--text)",
            transform: "translateX(-50%)",
          }}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <p className="text-xs" style={{ color: "var(--text3)" }}>To stay where we are</p>
          <p className="text-lg font-semibold tracking-tight">{fmt(load.week.needPts)} <span className="text-xs font-medium" style={{ color: "var(--text3)" }}>pts/week</span></p>
          <p className="text-xs" style={{ color: "var(--text3)" }}>{fmt(load.week.needPts / 7)} / day</p>
        </div>
        <div>
          <p className="text-xs" style={{ color: "var(--text3)" }}>Combined cap</p>
          <p className="text-lg font-semibold tracking-tight">{fmt(load.week.capPts)} <span className="text-xs font-medium" style={{ color: "var(--text3)" }}>pts/week max</span></p>
          <p className="text-xs" style={{ color: "var(--text3)" }}>{fmt(typicalPts)} typical · {fmt(typicalPts / 7)} / day</p>
        </div>
      </div>

      <div className="mt-3 pt-3" style={{ borderTop: "1px solid var(--border)" }}>
        <p className="text-xs" style={{ color: "var(--text3)" }}>To catch up</p>
        {dirty ? (
          <>
            <p className="text-lg font-semibold tracking-tight">{fmt(catchUpPts)} <span className="text-xs font-medium" style={{ color: "var(--text3)" }}>pts overdue</span></p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text3)" }}>
              {catchUpTasks} of {load.taskCount} in the catalog past due{pace ? ` · ${pace}` : ""}
            </p>
          </>
        ) : (
          <>
            <p className="text-lg font-semibold tracking-tight" style={{ color: "var(--green)" }}>Nothing is overdue</p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text3)" }}>Due today still counts as current</p>
          </>
        )}
      </div>

      <p className="text-xs mt-4" style={{ color: "var(--text3)" }}>
        {fmt(load.week.needTasks)} chores/week · {fmt(load.week.capTasks)} task seats/week
        {load.taskCount ? ` · ${load.taskCount} in the catalog` : ""}
      </p>
    </div>
  );
}
