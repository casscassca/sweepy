/* Scheduler and API tests run against an isolated in-memory database. */
import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";

type Row = Record<string, unknown>;
const root = process.cwd();
const nativeRequire = createRequire(path.join(root, "package.json"));

const MONDAY = "2027-01-04";
const TUESDAY = "2027-01-05";
const SATURDAY = "2027-01-02";
const SUNDAY = "2027-01-03";

let db: Record<string, Row[]>;
let winter = { on: true as boolean | null, changedAt: null as string | null };
let seq = 0;

function attach(model: string, row: Row): Row {
  if (model === "dailyAssignment") {
    const t = db.task.find((taskRow) => taskRow.id === row.taskId);
    return { ...row, task: t ? attach("task", t) : undefined, user: db.user.find((u) => u.id === row.userId) };
  }
  if (model === "task") {
    const assignableUsers = db.taskAssignableUser
      .filter((a) => a.taskId === row.id)
      .map((a) => ({ ...a, user: db.user.find((u) => u.id === a.userId) }));
    return { ...row, assignableUsers };
  }
  if (model === "completionLog") return { ...row, task: db.task.find((t) => t.id === row.taskId) };
  return { ...row };
}

function isObject(v: unknown): v is Row {
  return typeof v === "object" && v !== null && !(v instanceof Date) && !Array.isArray(v);
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (cond === undefined) return true;
    if (key === "OR") return (cond as Row[]).some((c) => matches(row, c));
    if (key === "AND") return (Array.isArray(cond) ? cond as Row[] : [cond as Row]).every((c) => matches(row, c));
    if (key === "NOT") return !matches(row, cond as Row);
    if (key === "date_taskId") return matches(row, cond as Row);
    const value = row[key];
    if (!isObject(cond)) {
      if (value instanceof Date && cond instanceof Date) return value.getTime() === cond.getTime();
      return value === cond;
    }
    if (isObject(value)) return matches(value, cond);
    return Object.entries(cond).every(([op, arg]) => {
      switch (op) {
        case "in": return (arg as unknown[]).includes(value);
        case "notIn": return !(arg as unknown[]).includes(value);
        case "not": return isObject(arg) ? !matches({ value }, { value: arg }) : value !== arg;
        case "lt": return value != null && (value as string) < (arg as string);
        case "lte": return value != null && (value as string) <= (arg as string);
        case "gt": return value != null && (value as string) > (arg as string);
        case "gte": return value != null && (value as string) >= (arg as string);
        case "equals": return value === arg;
        default: throw new Error("Unsupported test filter: " + key + "." + op);
      }
    });
  });
}

// Honor Prisma projections so a missing field in a scheduler query fails the test.
function project(row: Row, args: Row): Row {
  const spec = (args.select ?? args.include) as Record<string, unknown> | undefined;
  if (!spec) return { ...row };
  const out: Row = {};
  if (!args.select) {
    for (const [k, v] of Object.entries(row)) {
      if (!["task", "user", "assignableUsers"].includes(k)) out[k] = v;
    }
  }
  for (const [k, v] of Object.entries(spec)) {
    if (!v) continue;
    const value = row[k];
    if (isObject(v)) {
      if (Array.isArray(value)) out[k] = value.map((item) => project(item as Row, v));
      else if (isObject(value)) out[k] = project(value, v);
      else out[k] = value;
    } else {
      out[k] = value;
    }
  }
  return out;
}

function defaults(model: string): Row {
  if (model === "task") return {
    id: "t" + ++seq, roomId: null, difficulty: 1, frequencyDays: 1, allowedDays: null,
    activeMonths: null, winterRule: "any", notifyAt: "", lastDoneAt: null, oneOff: false,
    important: false, skipLimit: false, dueOnly: false, notes: "", hideFromCleaner: false,
    addonName: "", addonFrequencyDays: 0, addonPoints: 1, addonLastDoneAt: null,
    addon2Name: "", addon2FrequencyDays: 0, addon2Points: 1, addon2LastDoneAt: null,
  };
  if (model === "dailyAssignment") return {
    id: "a" + ++seq, order: 0, completedAt: null, completedById: null, remindAt: null,
    held: false, pinned: false, parked: false,
  };
  return { id: model + ++seq };
}

function create(model: string, input: Row): Row {
  const { assignableUsers, ...data } = input;
  const row = { ...defaults(model), ...data };
  if (model === "dailyAssignment" && db[model].some((a) => a.date === row.date && a.taskId === row.taskId)) {
    throw new Error("Duplicate assignment");
  }
  db[model].push(row);
  if (model === "task" && isObject(assignableUsers) && Array.isArray(assignableUsers.create)) {
    for (const a of assignableUsers.create as Row[]) db.taskAssignableUser.push({ ...a, taskId: row.id });
  }
  return attach(model, row);
}

function delegate(model: string) {
  const find = (args: Row = {}) => {
    const rows = db[model].map((r) => attach(model, r)).filter((r) => matches(r, args.where as Row | undefined));
    const order = args.orderBy ? (Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy]) as Record<string, string>[] : [];
    rows.sort((a, b) => {
      for (const o of order) {
        for (const [k, dir] of Object.entries(o)) {
          if (a[k] === b[k]) continue;
          const cmp = (a[k] as string) < (b[k] as string) ? -1 : 1;
          return dir === "desc" ? -cmp : cmp;
        }
      }
      return 0;
    });
    return rows;
  };
  const one = (args: Row = {}) => find(args)[0];
  return {
    findMany: async (args: Row = {}) => find(args).map((r) => project(r, args)),
    findFirst: async (args: Row = {}) => { const r = one(args); return r ? project(r, args) : null; },
    findUnique: async (args: Row = {}) => { const r = one(args); return r ? project(r, args) : null; },
    create: async (args: Row) => project(create(model, args.data as Row), args),
    createMany: async (args: Row) => {
      const data = args.data as Row[];
      data.forEach((d) => create(model, d));
      return { count: data.length };
    },
    update: async (args: Row) => {
      const found = db[model].find((r) => matches(attach(model, r), args.where as Row));
      if (!found) throw new Error("Missing " + model);
      Object.assign(found, args.data);
      return project(attach(model, found), args);
    },
    delete: async (args: Row) => {
      const found = db[model].find((r) => matches(attach(model, r), args.where as Row));
      db[model] = db[model].filter((r) => r !== found);
      return found;
    },
    deleteMany: async (args: Row = {}) => {
      const before = db[model].length;
      db[model] = db[model].filter((r) => !matches(attach(model, r), args.where as Row | undefined));
      return { count: before - db[model].length };
    },
    upsert: async (args: Row) => {
      const found = db[model].find((r) => matches(r, args.where as Row));
      if (found) { Object.assign(found, args.update); return { ...found }; }
      return create(model, args.create as Row);
    },
  };
}

const prisma = Object.fromEntries(
  ["task", "user", "dailyAssignment", "taskAssignableUser", "settings", "completionLog"].map((m) => [m, delegate(m)]),
);

const cache = new Map<string, { exports: Record<string, unknown> }>();
const stubs: Record<string, unknown> = {
  [path.join(root, "lib/prisma")]: { prisma },
  [path.join(root, "lib/ha")]: { haConfig: () => null },
  [path.join(root, "lib/ha-mqtt")]: { scheduleHaMqttSync: () => {} },
  [path.join(root, "lib/integration-log")]: { appendIntegrationLog: async () => {} },
  [path.join(root, "lib/winter-mode")]: { getWinterState: async () => winter },
};

function load<T>(name: string): T {
  const resolved = name.startsWith("@/") ? path.join(root, name.slice(2)) : name;
  if (resolved in stubs) return stubs[resolved] as T;
  const cached = cache.get(resolved);
  if (cached) return cached.exports as T;
  const file = resolved + ".ts";
  if (!fs.existsSync(file)) {
    if (resolved.startsWith(root + path.sep)) throw new Error("Cannot load " + resolved);
    return nativeRequire(name) as T;
  }
  const mod = { exports: {} as Record<string, unknown> };
  cache.set(resolved, mod);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
    fileName: file,
  }).outputText;
  const req = (id: string) => {
    if (id.startsWith(".")) return load(path.resolve(path.dirname(file), id));
    if (id.startsWith("@/")) return load(id);
    return nativeRequire(id);
  };
  const wrapper = vm.runInThisContext("(function(exports, require, module, __filename, __dirname) {" + code + "\n})", { filename: file });
  wrapper(mod.exports, req, mod, file, path.dirname(file));
  return mod.exports as T;
}

const scheduler = load<typeof import("./scheduler")>(path.join(root, "lib/scheduler"));
const collection = load<typeof import("../app/api/tasks/route")>("@/app/api/tasks/route");
const item = load<typeof import("../app/api/tasks/[id]/route")>("@/app/api/tasks/[id]/route");
const stats = load<typeof import("../app/api/stats/route")>("@/app/api/stats/route");

function user(id: string, over: Row = {}) {
  const row = {
    id, name: id, dailyCapacity: 3, dailyTaskLimit: 1, weekdayCapacities: "", weekdayTaskLimits: "",
    weekendShare: true, weekendCapacity: 1, weekendTaskLimit: 1,
    vacationOn: false, vacationStart: "", vacationEnd: "", cleaner: false,
    createdAt: new Date(2026, 0, ++seq), ...over,
  };
  db.user.push(row);
  return row;
}

function task(name: string, over: Row = {}, assignees = ["jason"]) {
  return create("task", {
    name, ...over,
    assignableUsers: { create: assignees.map((userId) => ({ userId })) },
  });
}

function assign(t: Row, date: string, over: Row = {}) {
  return create("dailyAssignment", { taskId: t.id, userId: "jason", date, ...over });
}

function names(date: string, userId = "jason") {
  return db.dailyAssignment
    .filter((a) => a.date === date && a.userId === userId)
    .map((a) => String(db.task.find((t) => t.id === a.taskId)?.name))
    .sort();
}

async function run(date = MONDAY) {
  return scheduler.runDailyAssignment(date, date, { prepare: false });
}

before(() => { mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T18:00:00Z") }); });
after(() => { mock.timers.reset(); });

beforeEach(() => {
  db = { task: [], user: [], dailyAssignment: [], taskAssignableUser: [], settings: [], completionLog: [] };
  db.settings.push({
    id: "singleton", houseVacation: false, houseVacationStart: "", houseVacationEnd: "",
    pauseDirtiness: false, dirtFrozenOn: "",
  });
  winter = { on: true, changedAt: null };
  user("jason");
  user("cass");
});

test("exempt chores always go out without using the daily task limit", async () => {
  task("Exempt A", { skipLimit: true, difficulty: 3 });
  task("Exempt B", { skipLimit: true, difficulty: 3 });
  task("Regular A");
  task("Regular B");
  await run();
  const today = names(MONDAY);
  assert.equal(today.length, 3);
  assert.ok(today.includes("Exempt A"));
  assert.ok(today.includes("Exempt B"));
  assert.equal(today.filter((n) => n.startsWith("Regular")).length, 1);
  assert.deepEqual(names(MONDAY, "cass"), []);
});

test("important chores still count toward the daily limit", async () => {
  task("Important", { important: true });
  task("Regular");
  task("Exempt", { skipLimit: true });
  await run();
  assert.deepEqual(names(MONDAY), ["Exempt", "Important"]);
});

test("existing open and completed exempt chores leave all points available", async () => {
  Object.assign(db.user[0], { dailyTaskLimit: 2 });
  const a = task("Exempt A", { skipLimit: true, difficulty: 3 });
  const b = task("Exempt B", { skipLimit: true, difficulty: 3 });
  assign(a, MONDAY, { completedAt: new Date() });
  assign(b, MONDAY);
  task("Three points", { difficulty: 3 });
  await run();
  assert.deepEqual(names(MONDAY), ["Exempt A", "Exempt B", "Three points"]);
  await scheduler.enforceCapacity(MONDAY, 1);
  assert.deepEqual(names(MONDAY), ["Exempt A", "Exempt B", "Three points"]);
});

test("weekend capacity excludes exempt chores on both days", async () => {
  const a = task("Saturday exempt", { skipLimit: true, difficulty: 3, allowedDays: "6" });
  assign(a, SATURDAY, { completedAt: new Date() });
  task("Sunday exempt", { skipLimit: true, difficulty: 3 });
  task("Regular");
  await run(SUNDAY);
  assert.deepEqual(names(SUNDAY), ["Regular", "Sunday exempt"]);
});

test("capacity enforcement keeps exempt chores and moves only regular overflow", async () => {
  assign(task("Exempt", { skipLimit: true }), MONDAY);
  assign(task("Regular A"), MONDAY);
  assign(task("Regular B"), MONDAY);
  await scheduler.enforceCapacity(MONDAY, 1);
  assert.equal(names(MONDAY).length, 2);
  assert.ok(names(MONDAY).includes("Exempt"));
  assert.equal(names(TUESDAY).length, 1);
});

test("reshuffling schedules due-only exempt chores without reserving capacity", async () => {
  task("Exempt due", { skipLimit: true, dueOnly: true, difficulty: 3 });
  task("Regular due", { dueOnly: true, difficulty: 3 });
  await scheduler.reshuffleFrom(MONDAY, 2, { keepHeld: true });
  assert.deepEqual(names(MONDAY), ["Exempt due", "Regular due"]);
});

test("exempt chores respect seasons, winter mode, allowed days, due dates, and vacations", async () => {
  task("Summer only", { skipLimit: true, activeMonths: "6,7,8" });
  task("Summer due", { skipLimit: true, dueOnly: true, activeMonths: "6,7,8" });
  task("Not in winter", { skipLimit: true, winterRule: "skip" });
  task("Tuesday only", { skipLimit: true, allowedDays: "2" });
  task("Later", { skipLimit: true, frequencyDays: 7, lastDoneAt: new Date(Date.now() + 24 * 60 * 60 * 1000) });
  task("Winter", { skipLimit: true, winterRule: "only", activeMonths: "1" });
  await run(MONDAY);
  assert.deepEqual(names(MONDAY), ["Winter"]);
  await run(TUESDAY);
  assert.deepEqual(names(TUESDAY), ["Tuesday only"]);

  db.dailyAssignment = [];
  winter = { on: false, changedAt: null };
  db.task = db.task.filter((t) => t.name === "Winter");
  await run(MONDAY);
  assert.deepEqual(names(MONDAY), []);

  task("Shared", { skipLimit: true }, []);
  db.user[0].vacationOn = true;
  await run(MONDAY);
  assert.deepEqual(names(MONDAY, "jason"), []);
  assert.deepEqual(names(MONDAY, "cass"), ["Shared"]);
});

function request(method: string, body: Row) {
  return new Request("http://localhost/api/tasks", {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

test("create and edit APIs save the option and leave other chores unchanged", async () => {
  const plain = await collection.POST(request("POST", { name: "Plain", difficulty: 1, frequencyDays: 1 }));
  assert.equal(plain.status, 201);
  const plainTask = await plain.json();
  assert.equal(plainTask.skipLimit, false);

  const created = await collection.POST(request("POST", { name: "Extra", difficulty: 2, frequencyDays: 1, skipLimit: true }));
  const extra = await created.json();
  assert.equal(extra.skipLimit, true);
  const ctx = { params: Promise.resolve({ id: extra.id as string }) };

  const unrelated = await item.PATCH(request("PATCH", { notes: "hello" }), ctx);
  assert.equal((await unrelated.json()).skipLimit, true);
  const off = await item.PATCH(request("PATCH", { skipLimit: false }), ctx);
  assert.equal((await off.json()).skipLimit, false);
  const on = await item.PATCH(request("PATCH", { skipLimit: true }), ctx);
  assert.equal((await on.json()).skipLimit, true);

  const invalid = await item.PATCH(request("PATCH", { skipLimit: "false", assignableUserIds: [] }), ctx);
  assert.equal(invalid.status, 400);
  assert.equal(db.task.find((t) => t.id === plainTask.id)?.skipLimit, false);

  db.completionLog.push({ id: "log", taskId: extra.id, userId: "jason", completedById: "jason", completedAt: new Date(), layer: "" });
  const result = await (await stats.GET()).json();
  assert.equal(result.people.find((p: { user: { id: string } }) => p.user.id === "jason").weekly, 2);
});
