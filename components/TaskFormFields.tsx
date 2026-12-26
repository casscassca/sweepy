"use client";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import DirtSlider from "@/components/DirtSlider";
import { comboTaskName, stackedTaskName } from "@/lib/addon";
import { lastDoneAtFromRatio } from "@/lib/dirtiness";
import { daysForFrequency, FREQ_UNITS, splitFrequency, type FreqUnit } from "@/lib/frequency";
import { allowedMask, DAY_SHORT, encodeAllowedDays } from "@/lib/allowed-days";
import { activeMonthMask, encodeActiveMonths, isSeasonal, MONTH_SHORT, SEASON_PRESETS } from "@/lib/seasons";
import { uiDirtAsOf } from "@/lib/vacation";
import { normalizeWinterRule, WINTER_RULES, type WinterRule } from "@/lib/winter";

export { formatFrequency } from "@/lib/frequency";
import NotificationTimeFields from "@/components/NotificationTimeFields";

export type TaskFormRoom = { id: string; name: string; icon: string };
export type TaskFormUser = { id: string; name: string; color: string; cleaner?: boolean };
export type TaskFormTask = {
  id: string;
  name: string;
  difficulty: number;
  frequencyDays: number;
  lastDoneAt: string | null;
  allowedDays: string | null;
  activeMonths?: string | null;
  winterRule?: string | null;
  important?: boolean;
  dueOnly?: boolean;
  hideFromCleaner?: boolean;
  notes?: string;
  notifyAt?: string;
  twoStep?: boolean;
  offStateName?: string;
  onStateName?: string;
  step1Name?: string;
  step2Name?: string;
  step1At?: string;
  step2At?: string;
  stateOn?: boolean;
  stateChangedAt?: string | null;
  roomId?: string | null;
  addonName?: string;
  addonFrequencyDays?: number;
  addonPoints?: number;
  addonLastDoneAt?: string | null;
  addon2Name?: string;
  addon2FrequencyDays?: number;
  addon2Points?: number;
  addon2LastDoneAt?: string | null;
  assignableUsers: { user: TaskFormUser }[];
};

export function parseTaskForm(form: HTMLFormElement) {
  const name = (form.elements.namedItem("name") as HTMLInputElement).value;
  const difficulty = Number((form.elements.namedItem("difficulty") as HTMLSelectElement).value);
  const freqCount = Number((form.elements.namedItem("freqCount") as HTMLInputElement).value);
  const freqUnit = ((form.elements.namedItem("freqUnit") as HTMLSelectElement).value || "week") as FreqUnit;
  const frequencyDays = daysForFrequency(freqCount, freqUnit);
  const selected = Array.from(form.querySelectorAll<HTMLInputElement>("input[name=assignable]:checked")).map((el) => el.value);
  const checkedDays = Array.from(form.querySelectorAll<HTMLInputElement>("input[name=day]:checked")).map((el) => Number(el.value));
  const allowedDays = encodeAllowedDays(checkedDays);
  // Unchecked "Seasonal" (or hidden fields) means all months and any time.
  const seasonalOn = (form.elements.namedItem("seasonal") as HTMLInputElement | null)?.checked ?? false;
  const winterField = form.querySelector<HTMLInputElement>("input[name=winterRule]:checked");
  const winterRule = seasonalOn && winterField ? normalizeWinterRule(winterField.value) : "any";
  const monthInputs = Array.from(form.querySelectorAll<HTMLInputElement>("input[name=month]"));
  const checkedMonths = monthInputs.filter((el) => el.checked).map((el) => Number(el.value));
  const activeMonths = seasonalOn && monthInputs.length > 0 ? encodeActiveMonths(checkedMonths) : null;
  const dirtRatio = Number((form.elements.namedItem("dirtRatio") as HTMLInputElement).value);
  const lastDone = lastDoneAtFromRatio(dirtRatio, frequencyDays);
  const important = (form.elements.namedItem("important") as HTMLInputElement)?.checked ?? false;
  const dueOnly = (form.elements.namedItem("dueOnly") as HTMLInputElement)?.checked ?? false;
  const hideFromCleaner = (form.elements.namedItem("hideFromCleaner") as HTMLInputElement)?.checked ?? false;
  const notes = ((form.elements.namedItem("notes") as HTMLTextAreaElement)?.value ?? "").trim();
  const roomField = form.elements.namedItem("roomId") as HTMLSelectElement | null;
  const roomId = roomField ? (roomField.value || null) : undefined;
  const field = (key: string) => (form.elements.namedItem(key) as HTMLInputElement | null)?.value ?? "";
  const notifyOn = (form.elements.namedItem("notifyOn") as HTMLInputElement | null)?.checked ?? false;
  const twoStep = notifyOn && ((form.elements.namedItem("twoStep") as HTMLInputElement | null)?.checked ?? false);
  const stepFields = {
    notifyAt: notifyOn && !twoStep ? field("notifyAt") : "",
    twoStep,
    // Left out when two-step is off, so saving doesn't wipe earlier names and times.
    ...(twoStep ? {
      step1Name: field("step1Name"),
      step2Name: field("step2Name"),
      step1At: field("step1At"),
      step2At: field("step2At"),
      onStateName: field("onStateName"),
      offStateName: field("offStateName"),
    } : {}),
  };
  const addonOn = !twoStep && ((form.elements.namedItem("addonOn") as HTMLInputElement)?.checked ?? false);
  const addonName = addonOn ? ((form.elements.namedItem("addonName") as HTMLInputElement)?.value ?? "").trim() : "";
  const addonFreqCount = Number((form.elements.namedItem("addonFreqCount") as HTMLInputElement)?.value);
  const addonFreqUnit = ((form.elements.namedItem("addonFreqUnit") as HTMLSelectElement)?.value || "week") as FreqUnit;
  const addonFrequencyDays = addonOn && addonName ? daysForFrequency(addonFreqCount, addonFreqUnit) : 0;
  const addonPointsRaw = Number((form.elements.namedItem("addonPoints") as HTMLSelectElement)?.value);
  const addonPoints = addonOn ? Math.min(2, Math.max(0, Number.isFinite(addonPointsRaw) ? addonPointsRaw : 1)) : 1;
  const addonDirtRatio = Number((form.elements.namedItem("addonDirtRatio") as HTMLInputElement)?.value);
  const addonLast = addonOn && addonName && addonFrequencyDays
    ? lastDoneAtFromRatio(Number.isFinite(addonDirtRatio) ? addonDirtRatio : 0, addonFrequencyDays)
    : null;
  const addon2On = addonOn && ((form.elements.namedItem("addon2On") as HTMLInputElement)?.checked ?? false);
  const addon2Name = addon2On ? ((form.elements.namedItem("addon2Name") as HTMLInputElement)?.value ?? "").trim() : "";
  const addon2FreqCount = Number((form.elements.namedItem("addon2FreqCount") as HTMLInputElement)?.value);
  const addon2FreqUnit = ((form.elements.namedItem("addon2FreqUnit") as HTMLSelectElement)?.value || "month") as FreqUnit;
  const addon2FrequencyDays = addon2On && addon2Name ? daysForFrequency(addon2FreqCount, addon2FreqUnit) : 0;
  const addon2PointsRaw = Number((form.elements.namedItem("addon2Points") as HTMLSelectElement)?.value);
  const addon2Points = addon2On ? Math.min(2, Math.max(0, Number.isFinite(addon2PointsRaw) ? addon2PointsRaw : 1)) : 1;
  const addon2DirtRatio = Number((form.elements.namedItem("addon2DirtRatio") as HTMLInputElement)?.value);
  const addon2Last = addon2On && addon2Name && addon2FrequencyDays
    ? lastDoneAtFromRatio(Number.isFinite(addon2DirtRatio) ? addon2DirtRatio : 0, addon2FrequencyDays)
    : null;
  return {
    name,
    difficulty,
    frequencyDays,
    allowedDays,
    activeMonths,
    winterRule,
    assignableUserIds: selected,
    // A two-step chore's history comes from its steps, not the dirtiness slider.
    ...(twoStep ? {} : { lastDoneAt: lastDone ? lastDone.toISOString() : null }),
    ...stepFields,
    important,
    dueOnly,
    hideFromCleaner,
    notes,
    ...(roomId !== undefined ? { roomId } : {}),
    addonName,
    addonFrequencyDays,
    addonPoints,
    addonLastDoneAt: addonLast ? addonLast.toISOString() : null,
    addon2Name,
    addon2FrequencyDays,
    addon2Points,
    addon2LastDoneAt: addon2Last ? addon2Last.toISOString() : null,
  };
}

export default function TaskFormFields({
  task,
  users,
  rooms,
  defaultRoomId,
  dirtAsOf,
}: {
  task?: TaskFormTask;
  users: TaskFormUser[];
  rooms?: TaskFormRoom[];
  defaultRoomId?: string | null;
  dirtAsOf?: Date;
}) {
  const [allowed, setAllowed] = useState(() => allowedMask(task?.allowedDays));
  const [months, setMonths] = useState(() => activeMonthMask(task?.activeMonths));
  const [winterRule, setWinterRule] = useState<WinterRule>(() => normalizeWinterRule(task?.winterRule));
  const [seasonal, setSeasonal] = useState(() => isSeasonal(task?.activeMonths) || normalizeWinterRule(task?.winterRule) !== "any");
  const initialFreq = splitFrequency(task?.frequencyDays ?? 7);
  const [freqCount, setFreqCount] = useState(initialFreq.count);
  const [freqUnit, setFreqUnit] = useState<FreqUnit>(initialFreq.unit);
  const frequencyDays = useMemo(() => daysForFrequency(freqCount, freqUnit), [freqCount, freqUnit]);
  const [notesOpen, setNotesOpen] = useState(false);
  const hasNotes = Boolean(task?.notes?.trim());
  const [taskName, setTaskName] = useState(task?.name ?? "");
  const [difficulty, setDifficulty] = useState(task?.difficulty ?? 1);
  const [twoStep, setTwoStep] = useState(Boolean(task?.twoStep));
  const [addonOn, setAddonOn] = useState(Boolean(task?.addonName?.trim()));
  const taskDirtAsOf = uiDirtAsOf(task ?? {}, dirtAsOf);
  const initialAddonFreq = splitFrequency(task?.addonFrequencyDays && task.addonFrequencyDays > 0 ? task.addonFrequencyDays : 21);
  const [addonFreqCount, setAddonFreqCount] = useState(initialAddonFreq.count);
  const [addonFreqUnit, setAddonFreqUnit] = useState<FreqUnit>(initialAddonFreq.unit);
  const [addonName, setAddonName] = useState(task?.addonName ?? "");
  const [addonPoints, setAddonPoints] = useState(
    typeof task?.addonPoints === "number" ? Math.min(2, Math.max(0, task.addonPoints)) : 1,
  );
  const addonFrequencyDays = useMemo(() => daysForFrequency(addonFreqCount, addonFreqUnit), [addonFreqCount, addonFreqUnit]);
  const [addon2On, setAddon2On] = useState(Boolean(task?.addon2Name?.trim()));
  const initialAddon2Freq = splitFrequency(task?.addon2FrequencyDays && task.addon2FrequencyDays > 0 ? task.addon2FrequencyDays : 30);
  const [addon2FreqCount, setAddon2FreqCount] = useState(initialAddon2Freq.count);
  const [addon2FreqUnit, setAddon2FreqUnit] = useState<FreqUnit>(initialAddon2Freq.unit);
  const [addon2Name, setAddon2Name] = useState(task?.addon2Name ?? "");
  const [addon2Points, setAddon2Points] = useState(
    typeof task?.addon2Points === "number" ? Math.min(2, Math.max(0, task.addon2Points)) : 1,
  );
  const addon2FrequencyDays = useMemo(() => daysForFrequency(addon2FreqCount, addon2FreqUnit), [addon2FreqCount, addon2FreqUnit]);
  const comboName = comboTaskName(taskName.trim() || "This", addonName.trim() || "…");
  const comboPts = Math.min(3, difficulty + addonPoints);
  const stackName = stackedTaskName(taskName.trim() || "This", addonName.trim() || "…", addon2Name.trim() || "…");
  const stackPts = Math.min(3, difficulty + addonPoints + addon2Points);

  return (
    <>
      <div>
        <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Task name</label>
        <input name="name" required value={taskName} onChange={(e) => setTaskName(e.target.value)} className="w-full" placeholder="e.g. Vacuum living room" />
      </div>
      {rooms && rooms.length > 0 && (
        <div>
          <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Room</label>
          <select name="roomId" defaultValue={task?.roomId ?? defaultRoomId ?? rooms[0]?.id ?? ""} className="w-full">
            {rooms.map((room) => (
              <option key={room.id} value={room.id}>{room.icon} {room.name}</option>
            ))}
          </select>
        </div>
      )}
      <label className="flex items-start gap-2.5 text-sm cursor-pointer">
        <input type="checkbox" name="important" defaultChecked={task?.important ?? false} className="mt-0.5" />
        <span>
          Important
          <span className="block text-xs font-normal mt-0.5" style={{ color: "var(--text3)" }}>
            Once due, stays at the top of the list until it’s done
          </span>
        </span>
      </label>
      <label className={`${twoStep ? "hidden" : "flex"} items-start gap-2.5 text-sm cursor-pointer`}>
        <input type="checkbox" name="dueOnly" defaultChecked={task?.dueOnly ?? false} className="mt-0.5" />
        <span>
          Only when due
          <span className="block text-xs font-normal mt-0.5" style={{ color: "var(--text3)" }}>
            Shows on the due day — won’t get pulled forward to fill an earlier list
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2.5 text-sm cursor-pointer">
        <input type="checkbox" name="hideFromCleaner" defaultChecked={task?.hideFromCleaner ?? false} className="mt-0.5" />
        <span>
          Don’t show for the cleaner
          <span className="block text-xs font-normal mt-0.5" style={{ color: "var(--text3)" }}>
            Leaves this off the list you send the cleaner
          </span>
        </span>
      </label>
      <div className="flex gap-3">
        <div className="flex-1">
          <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Difficulty</label>
          <select name="difficulty" value={difficulty} onChange={(e) => setDifficulty(Number(e.target.value))} className="w-full">
            <option value={1}>Quick (1 pt)</option>
            <option value={2}>Medium (2 pts)</option>
            <option value={3}>Big job (3 pts)</option>
          </select>
        </div>
        <div className={twoStep ? "hidden" : "flex-1"}>
          <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Every</label>
          <div className="flex gap-2">
            <div className="w-16 shrink-0">
              <input
                name="freqCount"
                type="number"
                min={1}
                max={99}
                required
                value={freqCount}
                onChange={(e) => setFreqCount(Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
              />
            </div>
            <select
              name="freqUnit"
              value={freqUnit}
              onChange={(e) => setFreqUnit(e.target.value as FreqUnit)}
              className="flex-1 min-w-0"
            >
              {FREQ_UNITS.map((u) => (
                <option key={u.value} value={u.value}>{freqCount === 1 ? u.singular : u.label}</option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className={twoStep ? "hidden" : ""}>
        <DirtSlider key={frequencyDays} lastDoneAt={task?.lastDoneAt} frequencyDays={frequencyDays} asOf={taskDirtAsOf} />
      </div>
      <label className={`${twoStep ? "hidden" : "flex"} items-start gap-2.5 text-sm cursor-pointer`}>
        <input type="checkbox" name="addonOn" checked={addonOn} onChange={(e) => {
          setAddonOn(e.target.checked);
          if (!e.target.checked) setAddon2On(false);
        }} className="mt-0.5" />
        <span>
          Also when due
          <span className="block text-xs font-normal mt-0.5" style={{ color: "var(--text3)" }}>
            Upgrade this row — Vacuum becomes Vacuum and mop
          </span>
        </span>
      </label>
      {addonOn && !twoStep && (
        <div
          className="rounded-xl p-3 space-y-3"
          style={{ background: "var(--surface2)", border: "1px solid var(--border)" }}
        >
          <div>
            <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Add-on name</label>
            <input name="addonName" value={addonName} onChange={(e) => setAddonName(e.target.value)} className="w-full" placeholder="e.g. Mop" />
          </div>
          <div className="flex gap-3">
            <div className="flex-1">
              <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Every</label>
              <div className="flex gap-2">
                <div className="w-16 shrink-0">
                  <input
                    name="addonFreqCount"
                    type="number"
                    min={1}
                    max={99}
                    value={addonFreqCount}
                    onChange={(e) => setAddonFreqCount(Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
                  />
                </div>
                <select
                  name="addonFreqUnit"
                  value={addonFreqUnit}
                  onChange={(e) => setAddonFreqUnit(e.target.value as FreqUnit)}
                  className="flex-1 min-w-0"
                >
                  {FREQ_UNITS.map((u) => (
                    <option key={u.value} value={u.value}>{addonFreqCount === 1 ? u.singular : u.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="w-24 shrink-0">
              <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Extra</label>
              <select name="addonPoints" value={addonPoints} onChange={(e) => setAddonPoints(Number(e.target.value))} className="w-full">
                <option value={0}>+0 pts</option>
                <option value={1}>+1 pt</option>
                <option value={2}>+2 pts</option>
              </select>
            </div>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text2)" }}>
            Usually <span className="font-medium" style={{ color: "var(--text)" }}>{taskName.trim() || "this"} · {difficulty} pt</span>
            <br />
            When {addonName.trim() || "the add-on"} is due: <span className="font-medium" style={{ color: "var(--text)" }}>{comboName} · {comboPts} pts</span>
          </p>
          <DirtSlider
            key={addonFrequencyDays}
            lastDoneAt={task?.addonLastDoneAt ?? task?.lastDoneAt ?? null}
            frequencyDays={addonFrequencyDays}
            asOf={taskDirtAsOf}
            name="addonDirtRatio"
            inputId="addon-dirt-ratio"
            label={`How long since ${addonName.trim() || "the add-on"}?`}
          />
          <label className="flex items-start gap-2.5 text-sm cursor-pointer">
            <input type="checkbox" name="addon2On" checked={addon2On} onChange={(e) => setAddon2On(e.target.checked)} className="mt-0.5" />
            <span>
              Also when due
              <span className="block text-xs font-normal mt-0.5" style={{ color: "var(--text3)" }}>
                Upgrade the add-on — {comboName} becomes {stackName}
              </span>
            </span>
          </label>
          {addon2On && (
            <div
              className="rounded-xl p-3 space-y-3"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <div>
                <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Add-on name</label>
                <input name="addon2Name" value={addon2Name} onChange={(e) => setAddon2Name(e.target.value)} className="w-full" placeholder="e.g. Baseboards" />
              </div>
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Every</label>
                  <div className="flex gap-2">
                    <div className="w-16 shrink-0">
                      <input
                        name="addon2FreqCount"
                        type="number"
                        min={1}
                        max={99}
                        value={addon2FreqCount}
                        onChange={(e) => setAddon2FreqCount(Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
                      />
                    </div>
                    <select
                      name="addon2FreqUnit"
                      value={addon2FreqUnit}
                      onChange={(e) => setAddon2FreqUnit(e.target.value as FreqUnit)}
                      className="flex-1 min-w-0"
                    >
                      {FREQ_UNITS.map((u) => (
                        <option key={u.value} value={u.value}>{addon2FreqCount === 1 ? u.singular : u.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="w-24 shrink-0">
                  <label className="block text-xs mb-1.5" style={{ color: "var(--text3)" }}>Extra</label>
                  <select name="addon2Points" value={addon2Points} onChange={(e) => setAddon2Points(Number(e.target.value))} className="w-full">
                    <option value={0}>+0 pts</option>
                    <option value={1}>+1 pt</option>
                    <option value={2}>+2 pts</option>
                  </select>
                </div>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: "var(--text2)" }}>
                When {addon2Name.trim() || "this add-on"} is due: <span className="font-medium" style={{ color: "var(--text)" }}>{stackName} · {stackPts} pts</span>
              </p>
              <DirtSlider
                key={addon2FrequencyDays}
                lastDoneAt={task?.addon2LastDoneAt ?? task?.addonLastDoneAt ?? task?.lastDoneAt ?? null}
                frequencyDays={addon2FrequencyDays}
                asOf={taskDirtAsOf}
                name="addon2DirtRatio"
                inputId="addon2-dirt-ratio"
                label={`How long since ${addon2Name.trim() || "this add-on"}?`}
              />
            </div>
          )}
        </div>
      )}
      <div>
        <label className="flex items-center gap-2 cursor-pointer text-sm">
          <input
            type="checkbox"
            name="seasonal"
            checked={seasonal}
            onChange={() => setSeasonal((prev) => {
              if (prev) {
                setMonths(Array.from({ length: 12 }, () => true));
                setWinterRule("any");
              }
              return !prev;
            })}
            className="rounded"
          />
          Seasonal
        </label>
        {seasonal && (
          <div className="mt-3 space-y-3 pl-6">
            <div>
        <label className="block text-xs mb-2" style={{ color: "var(--text3)" }}>
          Months <span style={{ color: "var(--text3)" }}>(when this chore shows up — all on = all year)</span>
        </label>
        <div className="grid grid-cols-6 gap-1.5">
          {MONTH_SHORT.map((label, i) => {
            const on = months[i];
            return (
              <label key={label} className="flex flex-col items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  name="month"
                  value={i + 1}
                  checked={on}
                  onChange={() => setMonths((prev) => {
                    const next = [...prev];
                    next[i] = !next[i];
                    return next;
                  })}
                  className="sr-only"
                />
                <span
                  className="w-full h-8 rounded-lg flex items-center justify-center text-xs font-medium transition-all"
                  style={{
                    background: on ? "var(--accent)" : "var(--surface2)",
                    color: on ? "white" : undefined,
                    border: `1px solid ${on ? "var(--accent)" : "var(--border)"}`,
                  }}
                >
                  {label}
                </span>
              </label>
            );
          })}
        </div>
        <div className="flex gap-1.5 flex-wrap mt-2">
          {[{ label: "All year", months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }, ...SEASON_PRESETS].map((preset) => {
            const active = months.every((on, i) => on === preset.months.includes(i + 1));
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => setMonths(Array.from({ length: 12 }, (_, i) => preset.months.includes(i + 1)))}
                className="px-2.5 py-1 rounded-lg text-xs font-medium transition-all"
                style={{
                  background: active ? "var(--accent)" : "var(--surface2)",
                  color: active ? "white" : "var(--text3)",
                  border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        {months.every((on) => !on) && (
          <p className="text-xs mt-1.5" style={{ color: "var(--text3)" }}>No months picked — saved as all year.</p>
        )}
      </div>
            <div>
        <label className="block text-xs mb-2" style={{ color: "var(--text3)" }}>
          Winter mode <span style={{ color: "var(--text3)" }}>(follows the winter mode toggle in Home Assistant)</span>
        </label>
        <div className="flex gap-1.5 flex-wrap" role="radiogroup" aria-label="Winter mode">
          {WINTER_RULES.map((rule) => {
            const on = winterRule === rule.value;
            return (
              <label key={rule.value} className="cursor-pointer" title={rule.hint}>
                <input
                  type="radio"
                  name="winterRule"
                  value={rule.value}
                  checked={on}
                  onChange={() => setWinterRule(rule.value)}
                  className="sr-only"
                />
                <span
                  className="inline-flex h-8 px-3 rounded-lg items-center text-xs font-medium transition-all"
                  style={{
                    background: on ? "var(--accent)" : "var(--surface2)",
                    color: on ? "white" : undefined,
                    border: "1px solid " + (on ? "var(--accent)" : "var(--border)"),
                  }}
                >
                  {rule.label}
                </span>
              </label>
            );
          })}
        </div>
        <p className="text-xs mt-1.5" style={{ color: "var(--text3)" }}>
          {WINTER_RULES.find((rule) => rule.value === winterRule)?.hint}
        </p>
      </div>
          </div>
        )}
      </div>
      <div>
        <label className="block text-xs mb-2" style={{ color: "var(--text3)" }}>
          Allowed days <span style={{ color: "var(--text3)" }}>(blank = any day)</span>
        </label>
        <div className="flex gap-1.5 flex-wrap">
          {DAY_SHORT.map((label, i) => {
            const on = allowed[i];
            return (
              <label key={i} className="flex flex-col items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  name="day"
                  value={i}
                  checked={on}
                  onChange={() => setAllowed((prev) => {
                    const next = [...prev];
                    next[i] = !next[i];
                    return next;
                  })}
                  className="sr-only"
                />
                <span
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-medium transition-all"
                  style={{
                    background: on ? "var(--accent)" : "var(--surface2)",
                    color: on ? "white" : undefined,
                    border: `1px solid ${on ? "var(--accent)" : "var(--border)"}`,
                  }}
                >
                  {label}
                </span>
              </label>
            );
          })}
        </div>
      </div>
      <NotificationTimeFields task={task} taskName={taskName} twoStep={twoStep} onTwoStepChange={setTwoStep} />
      {users.length > 0 && (
        <div>
          <label className="block text-xs mb-2" style={{ color: "var(--text3)" }}>
            Who can do this? <span style={{ color: "var(--text3)" }}>(blank = anyone)</span>
          </label>
          <div className="flex flex-wrap gap-3">
            {users.filter((u) => !u.cleaner).map((u) => {
              const checked = task?.assignableUsers.some((au) => au.user.id === u.id) ?? false;
              return (
                <label key={u.id} className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input type="checkbox" name="assignable" value={u.id} defaultChecked={checked} />
                  <span className="w-2 h-2 rounded-full" style={{ background: u.color }} />
                  {u.name}
                </label>
              );
            })}
          </div>
        </div>
      )}
      <div>
        <button
          type="button"
          onClick={() => setNotesOpen((v) => !v)}
          className="flex items-center gap-1 text-xs"
          style={{ color: "var(--text3)" }}
          aria-expanded={notesOpen}
        >
          {notesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          Notes
          {hasNotes && !notesOpen && <span style={{ color: "var(--text2)" }}>· added</span>}
        </button>
        <textarea
          name="notes"
          defaultValue={task?.notes ?? ""}
          rows={3}
          maxLength={2000}
          placeholder="Context that stays after this is checked off"
          className={`w-full mt-2 ${notesOpen ? "" : "hidden"}`}
        />
      </div>
    </>
  );
}
