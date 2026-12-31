"use client";
import { useState } from "react";
import { EVENING_TIME, formatClock, MORNING_TIME } from "@/lib/notification-time";

function TimeChoice({ name, label, initial }: { name: string; label: string; initial: string }) {
  const [time, setTime] = useState(initial);
  const [custom, setCustom] = useState(initial !== MORNING_TIME && initial !== EVENING_TIME);
  return (
    <div>
      <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>{label}</label>
      <div className="flex gap-2">
        <select
          aria-label={label}
          value={custom ? "custom" : time}
          onChange={(e) => {
            setCustom(e.target.value === "custom");
            if (e.target.value !== "custom") setTime(e.target.value);
          }}
          className="flex-1 min-w-0"
        >
          <option value={MORNING_TIME}>Morning ({formatClock(MORNING_TIME)})</option>
          <option value={EVENING_TIME}>Evening ({formatClock(EVENING_TIME)})</option>
          <option value="custom">Custom time</option>
        </select>
        {custom ? (
          <div className="w-32 shrink-0">
            <input type="time" name={name} required value={time} onChange={(e) => setTime(e.target.value)} className="w-full" />
          </div>
        ) : (
          <input type="hidden" name={name} value={time} />
        )}
      </div>
    </div>
  );
}

export default function NotificationTimeFields({ task }: { task?: { notifyAt?: string } }) {
  const [on, setOn] = useState(Boolean(task?.notifyAt));

  return (
    <div>
      <label className="flex items-center gap-2 cursor-pointer text-sm">
        <input
          type="checkbox"
          name="notifyOn"
          checked={on}
          onChange={(e) => setOn(e.target.checked)}
          className="rounded"
        />
        Notification time
      </label>
      {on && (
        <div className="mt-3 space-y-3 pl-6">
          <TimeChoice name="notifyAt" label="Send at" initial={task?.notifyAt || MORNING_TIME} />
          <p className="text-xs" style={{ color: "var(--text3)" }}>
            Sends a notification at this time on days this chore is assigned.
          </p>
        </div>
      )}
    </div>
  );
}
