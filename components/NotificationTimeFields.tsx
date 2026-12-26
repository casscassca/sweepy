"use client";
import { useState } from "react";
import { defaultStepNames, EVENING_TIME, formatClock, MORNING_TIME } from "@/lib/two-step";

type NotificationTask = {
  notifyAt?: string;
  twoStep?: boolean;
  offStateName?: string;
  onStateName?: string;
  step1Name?: string;
  step2Name?: string;
  step1At?: string;
  step2At?: string;
};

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

function NameField({ name, label, initial, placeholder }: { name: string; label: string; initial?: string; placeholder: string }) {
  return (
    <div className="flex-1 min-w-0">
      <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>{label}</label>
      <input name={name} defaultValue={initial ?? ""} maxLength={60} placeholder={placeholder} className="w-full" />
    </div>
  );
}

export default function NotificationTimeFields({
  task,
  taskName,
  twoStep,
  onTwoStepChange,
}: {
  task?: NotificationTask;
  taskName: string;
  twoStep: boolean;
  onTwoStepChange: (value: boolean) => void;
}) {
  const [on, setOn] = useState(Boolean(task?.notifyAt || task?.twoStep));
  const names = defaultStepNames(taskName);

  return (
    <div>
      <label className="flex items-center gap-2 cursor-pointer text-sm">
        <input
          type="checkbox"
          name="notifyOn"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            if (!e.target.checked) onTwoStepChange(false);
          }}
          className="rounded"
        />
        Notification time
      </label>
      {on && (
        <div className="mt-3 space-y-3 pl-6">
          {!twoStep && <TimeChoice name="notifyAt" label="Send at" initial={task?.notifyAt || MORNING_TIME} />}
          <label className="flex items-start gap-2.5 text-sm cursor-pointer">
            <input type="checkbox" name="twoStep" checked={twoStep} onChange={(e) => onTwoStepChange(e.target.checked)} className="mt-0.5" />
            <span>
              Two-step
              <span className="block text-xs font-normal mt-0.5" style={{ color: "var(--text3)" }}>
                Do it, then undo it later, like covering and uncovering. Use Seasonal to limit when step 1 shows up.
              </span>
            </span>
          </label>
          {twoStep && (
            <div className="rounded-xl p-3 space-y-3" style={{ background: "var(--surface2)", border: "1px solid var(--border)" }}>
              <div className="flex gap-3">
                <NameField name="step1Name" label="Step 1" initial={task?.step1Name} placeholder={names.step1} />
                <NameField name="step2Name" label="Step 2" initial={task?.step2Name} placeholder={names.step2} />
              </div>
              <TimeChoice name="step1At" label="Step 1 time" initial={task?.step1At || EVENING_TIME} />
              <TimeChoice name="step2At" label="Step 2 time (only after step 1 is done)" initial={task?.step2At || MORNING_TIME} />
              <div className="flex gap-3">
                <NameField name="onStateName" label="State after step 1" initial={task?.onStateName} placeholder="Covered" />
                <NameField name="offStateName" label="State after step 2" initial={task?.offStateName} placeholder="Uncovered" />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
