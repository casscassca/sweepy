import { format } from "date-fns";
import { prisma } from "./prisma";
import { calendarDayStr } from "./dates";
import { isAllowedOnDate } from "./allowed-days";
import { isChoreActive } from "./seasons";
import { getWinterState } from "./winter-mode";
import { personCapOnDate } from "./capacity";
import { personAway } from "./vacation";
import { loadVacationContext } from "./vacation-db";
import { dismissAssignmentNotify } from "./scheduler";
import { publishHaMqttTaskEvent, scheduleHaMqttSync } from "./ha-mqtt";
import { countsForLoad, planTwoStep, STEP_LAYERS, step2Date } from "./two-step";

let syncLock: Promise<unknown> = Promise.resolve();

/** Bring every two-step chore's open rows in line with its state and season. */
export function syncTwoStep(today = calendarDayStr()) {
  const run = syncLock.then(() => runSync(today));
  syncLock = run.catch(() => {});
  return run;
}

async function remove(ids: string[]) {
  if (ids.length === 0) return;
  // Dismiss first: clearing a banner needs the row.
  for (const id of ids) await dismissAssignmentNotify(id);
  await prisma.dailyAssignment.deleteMany({ where: { id: { in: ids } } });
}

async function runSync(today: string) {
  // Chores that stopped being two-step (or became one) leave no rows behind.
  const stale = await prisma.dailyAssignment.findMany({
    where: {
      completedAt: null,
      OR: [{ step: { gt: 0 }, task: { twoStep: false } }, { step: 0, task: { twoStep: true } }],
    },
    select: { id: true },
  });
  await remove(stale.map((r) => r.id));
  await prisma.task.updateMany({
    where: { twoStep: false, stateOn: true },
    data: { stateOn: false, stateChangedAt: null, stateChangedBy: "" },
  });

  const tasks = await prisma.task.findMany({
    where: { twoStep: true },
    include: { assignableUsers: true, assignments: true },
  });
  if (tasks.length === 0) return;

  const winter = await getWinterState();
  const vac = await loadVacationContext(today);
  const users = await prisma.user.findMany({ where: { cleaner: false }, orderBy: { createdAt: "asc" } });
  const now = format(new Date(), "HH:mm");

  for (const task of tasks) {
    const assignable = task.assignableUsers.length > 0 ? task.assignableUsers.map((a) => a.userId) : users.map((u) => u.id);
    const presentOn = (date: string) => users.filter((u) => assignable.includes(u.id) && !personAway(u, vac.house, date));
    const plan = planTwoStep({
      stateOn: task.stateOn,
      step2At: task.step2At,
      rows: task.assignments,
      today,
      now,
      active: (day) => isChoreActive(task, day, winter),
      allowed: (day) => isAllowedOnDate(task.allowedDays, day),
    });
    await remove(plan.remove);
    if (plan.create.length || plan.remove.length || plan.move.length) scheduleHaMqttSync();
    for (const { id, date } of plan.move) {
      await prisma.dailyAssignment.update({ where: { id }, data: { date } });
    }

    for (const { date, step } of plan.create) {
      let userId: string | undefined;
      if (step === 2) {
        // Whoever covered gets the uncover.
        const last = task.assignments
          .filter((a) => a.step === 1 && a.completedAt)
          .sort((a, b) => b.completedAt!.getTime() - a.completedAt!.getTime())[0];
        userId = last?.userId;
      }
      userId ??= await roomiest(date, presentOn(date));
      if (!userId) continue;
      await prisma.dailyAssignment.createMany({
        data: [{ date, step, userId, taskId: task.id, order: await nextOrder(date, userId) }],
        skipDuplicates: true,
      });
    }

    // Reassign open rows whose person is away or no longer allowed to do it.
    const open = await prisma.dailyAssignment.findMany({
      where: { taskId: task.id, completedAt: null, skippedAt: null, held: false },
    });
    for (const row of open) {
      const present = presentOn(row.date);
      if (present.some((u) => u.id === row.userId)) continue;
      const userId = await roomiest(row.date, present);
      if (userId) await prisma.dailyAssignment.update({ where: { id: row.id }, data: { userId } });
      else if (row.step === 1) await remove([row.id]);
    }
  }
}

async function roomiest(date: string, people: Array<Parameters<typeof personCapOnDate>[0] & { id: string }>) {
  if (people.length === 0) return undefined;
  const rows = await prisma.dailyAssignment.findMany({
    where: { date, parked: false },
    include: { task: { select: { difficulty: true } } },
  });
  let best: { id: string; left: number } | null = null;
  for (const person of people) {
    const used = rows
      .filter((r) => r.userId === person.id && countsForLoad(r))
      .reduce((sum, r) => sum + r.task.difficulty, 0);
    const left = personCapOnDate(person, date).pts - used;
    if (!best || left > best.left) best = { id: person.id, left };
  }
  return best?.id;
}

async function nextOrder(date: string, userId: string) {
  const last = await prisma.dailyAssignment.findFirst({
    where: { date, userId },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  return (last?.order ?? -1) + 1;
}

/** Done on a cover or uncover row: flip the chore's state and queue what comes next. */
export async function completeStep(opts: { assignmentId: string; completedById?: string | null; completedAt?: Date; layer?: "step1x" }) {
  const row = await prisma.dailyAssignment.findUnique({
    where: { id: opts.assignmentId },
    include: { task: true, user: true },
  });
  if (!row || row.step === 0) return { ok: false as const, status: 404 as const, reason: "not found" };
  const on = row.step === 1;
  const at = opts.completedAt ?? new Date();
  const completedById = opts.completedById || null;
  const actor = completedById ? await prisma.user.findUnique({ where: { id: completedById } }) : null;

  // The state change is the claim, so a double tap only counts once.
  const claimed = row.completedAt
    ? { count: 0 }
    : await prisma.task.updateMany({
      where: { id: row.taskId, twoStep: true, stateOn: !on },
      data: { stateOn: on, stateChangedAt: at, stateChangedBy: actor?.name ?? row.user.name, lastDoneAt: at },
    });
  if (claimed.count === 0) {
    await dismissAssignmentNotify(row.id);
    return { ok: true as const, assignment: row, alreadyDone: true as const };
  }

  const today = calendarDayStr();
  let date = row.date;
  // Doing a future day's row early counts as doing it today.
  if (date > today) {
    const clash = await prisma.dailyAssignment.findUnique({
      where: { date_taskId_step: { date: today, taskId: row.taskId, step: row.step } },
    });
    if (!clash?.completedAt) {
      if (clash) await prisma.dailyAssignment.delete({ where: { id: clash.id } });
      date = today;
    }
  }
  await dismissAssignmentNotify(row.id);
  const userId = completedById ?? row.userId;
  const assignment = await prisma.dailyAssignment.update({
    where: { id: row.id },
    data: { date, userId, completedById, completedAt: at, skippedAt: null, remindAt: null },
  });
  await prisma.completionLog.create({
    data: { taskId: row.taskId, userId, completedById, completedAt: at, layer: opts.layer ?? (on ? "step1" : "step2") },
  });

  if (on) {
    let next = step2Date(date, today, row.task.step1At, row.task.step2At);
    const taken = await prisma.dailyAssignment.findUnique({
      where: { date_taskId_step: { date: next, taskId: row.taskId, step: 2 } },
    });
    if (taken?.completedAt) next = format(new Date(new Date(`${next}T12:00:00`).getTime() + 86_400_000), "yyyy-MM-dd");
    await prisma.dailyAssignment.createMany({
      data: [{ date: next, step: 2, userId, taskId: row.taskId, order: await nextOrder(next, userId) }],
      skipDuplicates: true,
    });
  }

  await syncTwoStep(today);
  void publishHaMqttTaskEvent({ kind: "completed", taskId: row.taskId, completedAt: at, userId, completedById });
  scheduleHaMqttSync();
  return { ok: true as const, assignment };
}

/** The chore card's check button: do whichever step the state calls for. */
export async function completeNextStep(opts: { taskId: string; completedById?: string | null; completedAt?: Date }) {
  const task = await prisma.task.findUnique({ where: { id: opts.taskId }, include: { assignableUsers: true } });
  if (!task) return { ok: false as const, status: 404 as const, reason: "not found" };
  const today = calendarDayStr();
  await syncTwoStep(today);
  if (task.stateOn) {
    const open = await prisma.dailyAssignment.findFirst({ where: { taskId: task.id, step: 2, completedAt: null } });
    if (!open) return { ok: false as const, status: 404 as const, reason: "not found" };
    return completeStep({ ...opts, assignmentId: open.id });
  }
  let row = await prisma.dailyAssignment.findUnique({
    where: { date_taskId_step: { date: today, taskId: task.id, step: 1 } },
  });
  let layer: "step1x" | undefined;
  if (row?.completedAt) {
    // Covered again on a day that was already charged.
    row = await prisma.dailyAssignment.update({ where: { id: row.id }, data: { completedAt: null, completedById: null } });
    layer = "step1x";
  }
  if (!row) {
    const userId = opts.completedById
      || task.assignableUsers[0]?.userId
      || (await prisma.user.findFirst({ where: { cleaner: false }, orderBy: { createdAt: "asc" } }))?.id;
    if (!userId) return { ok: false as const, status: 422 as const, reason: "no people to assign to" };
    row = await prisma.dailyAssignment.create({
      data: { date: today, step: 1, taskId: task.id, userId, held: true, order: await nextOrder(today, userId) },
    });
  }
  return completeStep({ ...opts, assignmentId: row.id, layer });
}

/** Skip tonight: nothing changes state and nothing is charged. */
export async function skipStep(assignmentId: string) {
  const row = await prisma.dailyAssignment.findUnique({ where: { id: assignmentId } });
  if (!row || row.step !== 1) return { ok: false as const, status: 404 as const, reason: "not found" };
  if (row.completedAt) return { ok: true as const, alreadyDone: true as const };
  await dismissAssignmentNotify(row.id);
  await prisma.dailyAssignment.update({ where: { id: row.id }, data: { skippedAt: new Date(), remindAt: null } });
  scheduleHaMqttSync();
  return { ok: true as const, skipped: true as const };
}

/** Undo a cover or uncover. Only the latest one moves the state back. */
export async function uncompleteStepLog(log: { id: string; taskId: string; layer: string; completedAt: Date }) {
  const logs = await prisma.completionLog.findMany({
    where: { taskId: log.taskId, layer: { in: STEP_LAYERS } },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
  });
  if (logs[0]?.id === log.id) {
    const step = log.layer === "step2" ? 2 : 1;
    const previous = logs[1] ?? null;
    const by = previous
      ? await prisma.user.findUnique({ where: { id: previous.completedById ?? previous.userId } })
      : null;
    await prisma.task.update({
      where: { id: log.taskId },
      data: {
        stateOn: step === 2,
        stateChangedAt: previous?.completedAt ?? null,
        stateChangedBy: by?.name ?? "",
        lastDoneAt: previous?.completedAt ?? null,
      },
    });
    const done = await prisma.dailyAssignment.findMany({ where: { taskId: log.taskId, step, completedAt: { not: null } } });
    const row = done.find((a) => Math.abs(a.completedAt!.getTime() - log.completedAt.getTime()) < 5000);
    if (step === 1) await prisma.dailyAssignment.deleteMany({ where: { taskId: log.taskId, step: 2, completedAt: null } });
    else await prisma.dailyAssignment.deleteMany({ where: { taskId: log.taskId, step: 1, completedAt: null, date: calendarDayStr() } });
    if (row && log.layer !== "step1x") {
      await prisma.dailyAssignment.update({ where: { id: row.id }, data: { completedAt: null, completedById: null } });
    }
  }
  await prisma.completionLog.delete({ where: { id: log.id } });
  await syncTwoStep();
  scheduleHaMqttSync();
  return { ok: true as const };
}
