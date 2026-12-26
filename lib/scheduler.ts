import { prisma } from "./prisma";
import { haConfig, listHaNotifyCatalog, postNotify, resolveNotifyTarget } from "./ha";
import { appendIntegrationLog } from "./integration-log";
import { displayTaskDifficulty, displayTaskName, isTaskEligible } from "./addon";
import { dirtinessRatio, dueOnAllowedDay } from "./dirtiness";
import { addCalendarDays, calendarDayStr } from "./dates";
import {
  capacityLoad,
  isWeekendDate,
  overflowNextDate,
  personCapOnDate,
  personWeekendOn,
  personWeekendPot,
  weekendFillRemaining,
  weekendPair,
  type PersonCaps,
} from "./capacity";
import { canSpillForCapacity, keepsDueDay, rankForSpill } from "./capacity-policy";
import { dirtAsOfForTask, nextPresentDay, personAway, returnDay } from "./vacation";
import { applyDirtPause, expireHouseVacation, loadVacationContext } from "./vacation-db";
import { isAllowedOnDate } from "./allowed-days";
import { isChoreActive, isInSeason, nextAllowedInSeason, seasonalLastDone, withSeasonalDirt } from "./seasons";
import { getWinterState } from "./winter-mode";
import type { WinterState } from "./winter";

type WinterTask = { allowedDays?: string | null; activeMonths?: string | null; winterRule?: string | null };

/** Next allowed weekday in season, unless winter mode currently rules the chore out. */
function nextActiveDay(
  task: WinterTask,
  winter: WinterState,
  from: string,
  until?: string,
  allowedDays: string | null | undefined = task.allowedDays,
): string | null {
  return nextAllowedInSeason(allowedDays, task.activeMonths, from, until, { winterRule: task.winterRule, winter });
}
import { scheduleHaMqttSync } from "./ha-mqtt";
import { pickAddAssignee } from "./add-to-day";
import { inDayList, notifyTimeFor, stateLine, stepName } from "./two-step";
import { syncTwoStep } from "./two-step-db";
import { addDays, format, parseISO } from "date-fns";

function todayStr() {
  return calendarDayStr(new Date());
}

async function relocateOpen(
  id: string,
  taskId: string,
  date: string,
  extra: { parked?: boolean; held?: boolean } = {},
) {
  const clash = await prisma.dailyAssignment.findUnique({
    where: { date_taskId_step: { date, taskId, step: 0 } },
  });
  if (clash && clash.id !== id) {
    const moving = await prisma.dailyAssignment.findUnique({
      where: { id },
      select: { pinned: true, held: true },
    });
    if (moving?.pinned || moving?.held) {
      await prisma.dailyAssignment.update({
        where: { id: clash.id },
        data: {
          pinned: clash.pinned || moving.pinned,
          held: clash.held || moving.held,
        },
      });
    }
    await prisma.dailyAssignment.delete({ where: { id } });
    return;
  }
  await prisma.dailyAssignment.update({ where: { id }, data: { date, ...extra } });
}

/** Keep the earliest open assignment per task; drop later copies. */
export async function dedupeOpenAssignments() {
  const open = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, step: 0 },
    orderBy: [{ date: "asc" }, { order: "asc" }],
    select: { id: true, taskId: true },
  });
  const seen = new Set<string>();
  const extra: string[] = [];
  for (const a of open) {
    if (seen.has(a.taskId)) extra.push(a.id);
    else seen.add(a.taskId);
  }
  if (extra.length > 0) {
    await prisma.dailyAssignment.deleteMany({ where: { id: { in: extra } } });
  }
  return extra.length;
}

/** Auto-scheduled rows that are still too clean come off the list. Held ones stay. */
export async function dropCleanUnheldAssignments() {
  const open = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, held: false, parked: false, step: 0 },
    include: { task: { select: { activeMonths: true, winterRule: true, lastDoneAt: true, frequencyDays: true, oneOff: true, important: true, dueOnly: true, addonName: true, addonFrequencyDays: true, addonPoints: true, addonLastDoneAt: true, addon2Name: true, addon2FrequencyDays: true, addon2Points: true, addon2LastDoneAt: true } } },
  });
  const { house } = await loadVacationContext(todayStr());
  const day = todayStr();
  const winter = await getWinterState();
  const drop = open
    .filter((a) => {
      if (a.task.oneOff) return false;
      const asOf = house.pauseDirtiness && house.dirtFrozenOn
        ? dirtAsOfForTask(house, day, a.task)
        : new Date(`${a.date}T12:00:00`);
      return !isTaskEligible(withSeasonalDirt(a.task, a.date, winter), asOf);
    })
    .map((a) => a.id);
  if (drop.length > 0) {
    await prisma.dailyAssignment.deleteMany({ where: { id: { in: drop } } });
  }
  return drop.length;
}

/** Unfinished chores from earlier days roll to the next day they are allowed on. */
export async function rollForwardPastAssignments(today = todayStr()) {
  const { awayIds } = await loadVacationContext(today);
  const past = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, parked: false, step: 0, date: { lt: today } },
    include: { task: { select: { allowedDays: true, activeMonths: true, winterRule: true } } },
  });
  const winter = await getWinterState();
  for (const a of past) {
    if (awayIds.has(a.userId)) continue;
    const target = nextActiveDay(a.task, winter, today);
    if (!target) continue;
    await relocateOpen(a.id, a.taskId, target);
  }
  return past.length;
}

const TASK_LOAD_SELECT = {
  difficulty: true,
  lastDoneAt: true,
  frequencyDays: true,
  oneOff: true,
  important: true,
  dueOnly: true,
  allowedDays: true,
  activeMonths: true,
  winterRule: true,
  addonName: true,
  addonFrequencyDays: true,
  addonPoints: true,
  addonLastDoneAt: true,
  addon2Name: true,
  addon2FrequencyDays: true,
  addon2Points: true,
  addon2LastDoneAt: true,
} as const;

async function catalogUseOn(date: string, userId: string) {
  const rows = await prisma.dailyAssignment.findMany({
    where: { date, userId, parked: false, skippedAt: null, step: { not: 2 } },
    include: { task: { select: TASK_LOAD_SELECT } },
  });
  const asOf = new Date(`${date}T12:00:00`);
  return capacityLoad(rows, (a) => displayTaskDifficulty(a.task, asOf));
}

async function weekendRemaining(date: string, userId: string, person: PersonCaps) {
  const pair = weekendPair(date);
  if (!pair) return { pts: 0, tasks: 0 };
  const pot = personWeekendPot(person);
  const [sat, sun] = await Promise.all([catalogUseOn(pair.sat, userId), catalogUseOn(pair.sun, userId)]);
  return weekendFillRemaining(date, pot, sat, sun);
}

async function handOffToSomeoneWithRoom(opts: {
  assignmentId: string;
  date: string;
  fromUserId: string;
  allowedDays: string | null;
  assignableUserIds: string[];
  difficulty: number;
  users: Array<PersonCaps & { id: string; vacationOn: boolean; vacationStart: string | null; vacationEnd: string | null }>;
  house: { houseVacation: boolean; houseVacationStart: string; houseVacationEnd: string };
}) {
  if (!isAllowedOnDate(opts.allowedDays, opts.date)) return false;
  const pool = (opts.assignableUserIds.length > 0 ? opts.assignableUserIds : opts.users.map((u) => u.id))
    .filter((uid) => uid !== opts.fromUserId);
  let best: { id: string; pts: number } | null = null;
  for (const uid of pool) {
    const person = opts.users.find((u) => u.id === uid);
    if (!person || personAway(person, opts.house, opts.date)) continue;
    const rem = await remainingOnDate(opts.date, uid, person, { pts: 0, tasks: 0 });
    if (rem.tasks < 1 || rem.pts < opts.difficulty) continue;
    if (!best || rem.pts > best.pts) best = { id: uid, pts: rem.pts };
  }
  if (!best) return false;
  const last = await prisma.dailyAssignment.findFirst({
    where: { date: opts.date, userId: best.id },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  await prisma.dailyAssignment.update({
    where: { id: opts.assignmentId },
    data: { userId: best.id, order: (last?.order ?? -1) + 1 },
  });
  return true;
}

/**
 * Every row on the day counts, including pins, one-offs, and completed work.
 * Pins, one-offs, and important chores may sit over the cap. Dragged chores
 * beat ordinary autos, but slide forward when pins or important chores already
 * fill the day. Ordinary autos never stay over the cap.
 */
export async function enforceCapacity(fromDate = todayStr(), horizon = 21) {
  const users = await prisma.user.findMany({
    where: { cleaner: false },
    select: {
      id: true,
      dailyCapacity: true,
      dailyTaskLimit: true,
      weekdayCapacities: true,
      weekdayTaskLimits: true,
      weekendShare: true,
      weekendCapacity: true,
      weekendTaskLimit: true,
      vacationOn: true,
      vacationStart: true,
      vacationEnd: true,
    },
  });
  const vac = await loadVacationContext(fromDate);
  const winter = await getWinterState();
  const start = parseISO(`${fromDate}T12:00:00`);

  for (let i = 0; i < horizon; i++) {
    const date = format(addDays(start, i), "yyyy-MM-dd");
    const open = await prisma.dailyAssignment.findMany({
      where: { date, completedAt: null, parked: false, skippedAt: null },
      include: {
        task: {
          select: {
            ...TASK_LOAD_SELECT,
            assignableUsers: { select: { userId: true } },
          },
        },
      },
    });

    const byUser = new Map<string, typeof open>();
    for (const a of open) {
      const list = byUser.get(a.userId) ?? [];
      list.push(a);
      byUser.set(a.userId, list);
    }

    for (const [userId, items] of byUser) {
      const person = users.find((u) => u.id === userId);
      if (person && personAway(person, vac.house, date)) continue;
      let usedPts: number;
      let usedTasks: number;
      let limitPts: number;
      let limitTasks: number;
      if (person && personWeekendOn(person) && isWeekendDate(date)) {
        const pot = personWeekendPot(person);
        const rem = await weekendRemaining(date, userId, person);
        usedPts = pot.pts - rem.pts;
        usedTasks = pot.tasks - rem.tasks;
        limitPts = pot.pts;
        limitTasks = pot.tasks;
      } else {
        const dayCap = person ? personCapOnDate(person, date) : { pts: 6, tasks: 6 };
        const used = await catalogUseOn(date, userId);
        usedPts = used.pts;
        usedTasks = used.tasks;
        limitPts = dayCap.pts;
        limitTasks = dayCap.tasks;
      }
      const ranked = rankForSpill(
        items
          .filter((a) => !a.task.oneOff && a.step === 0)
          .map((a) => {
            const taskAsOf = dirtAsOfForTask(vac.house, date, a.task);
            return {
              ...a,
              exclusive: a.task.assignableUsers.length === 1,
              dirt: dirtinessRatio(seasonalLastDone(a.task, date, winter), a.task.frequencyDays, taskAsOf),
              taskAsOf,
            };
          })
          .filter(canSpillForCapacity),
      );
      let idx = 0;
      while ((usedPts > limitPts || usedTasks > limitTasks) && idx < ranked.length) {
        const spill = ranked[idx++];
        const difficulty = displayTaskDifficulty(spill.task, spill.taskAsOf);
        // A manual move belongs on this person's day. If it has to leave, it
        // slides forward instead of being handed to someone else.
        const handed = spill.held
          ? false
          : await handOffToSomeoneWithRoom({
            assignmentId: spill.id,
            date,
            fromUserId: userId,
            allowedDays: spill.task.allowedDays,
            assignableUserIds: spill.task.assignableUsers.map((au) => au.userId),
            difficulty,
            users,
            house: vac.house,
          });
        if (handed) {
          usedPts -= difficulty;
          usedTasks -= 1;
          continue;
        }
        if (keepsDueDay(spill)) continue;
        const dest = nextActiveDay(
          spill.task,
          winter,
          nextPresentDay(
            person ?? { vacationOn: false },
            vac.house,
            overflowNextDate(date, person ? personWeekendOn(person) : false),
          ),
        );
        if (!dest || dest === date) continue;
        await relocateOpen(spill.id, spill.taskId, dest);
        usedPts -= difficulty;
        usedTasks -= 1;
      }
    }
  }
}

/** Wipe auto catalog rows from today forward, then refill around what should stay. */
export async function reshuffleFrom(
  fromDate = todayStr(),
  horizon = 21,
  opts?: { keepHeld?: boolean },
) {
  await prepareAssignments(fromDate);
  const start = parseISO(`${fromDate}T12:00:00`);
  const days = Array.from({ length: horizon }, (_, i) => format(addDays(start, i), "yyyy-MM-dd"));
  await prisma.dailyAssignment.deleteMany({
    where: {
      date: { in: days },
      completedAt: null,
      pinned: false,
      parked: false,
      step: 0,
      ...(opts?.keepHeld ? { held: false } : {}),
      task: { oneOff: false },
    },
  });
  let assigned = 0;
  for (const date of days) {
    await placeDueOnlyOnDueDays(fromDate, horizon, date);
    assigned += (await runDailyAssignment(date, fromDate, { prepare: false })).assigned;
  }
  await enforceCapacity(fromDate, horizon);
  scheduleHaMqttSync();
  return { assigned };
}

/**
 * Open chores sitting on a day outside their season leave the schedule. Pinned
 * and held ones move to the first in-season day inside the planning window so
 * the manual placement survives; the rest are removed and come back through
 * normal scheduling when their season starts. Anything past the window is
 * removed and re-planned later.
 */
export async function moveOutOfSeasonAssignments(today = todayStr(), horizon = 21) {
  const until = addCalendarDays(today, horizon - 1);
  const winter = await getWinterState();
  const open = await prisma.dailyAssignment.findMany({
    where: {
      completedAt: null,
      step: 0,
      task: { oneOff: false, OR: [{ activeMonths: { not: null } }, { winterRule: { not: "any" } }] },
    },
    include: { task: { select: { allowedDays: true, activeMonths: true, winterRule: true } } },
  });
  let moved = 0;
  for (const a of open) {
    if (isChoreActive(a.task, a.date, winter)) continue;
    const from = a.date < today ? today : a.date;
    const target = (a.pinned || a.held) && !a.parked
      ? nextActiveDay(a.task, winter, from, until)
      : null;
    if (target && target !== a.date) {
      await relocateOpen(a.id, a.taskId, target);
    } else {
      await prisma.dailyAssignment.delete({ where: { id: a.id } });
      void dismissAssignmentNotify(a.id);
    }
    moved++;
  }
  return moved;
}

let prepareLock: Promise<void> = Promise.resolve();

export async function prepareAssignments(notBefore = todayStr()) {
  const previous = prepareLock;
  let unlock = () => {};
  prepareLock = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  await previous;
  try {
    await expireHouseVacation(notBefore);
    // First, so cover rows are already counted when everything else is fitted in.
    await syncTwoStep();
    await applyDirtPause(notBefore);
    await applyVacation(notBefore);
    const duplicates = await dedupeOpenAssignments();
    const rolled = await rollForwardPastAssignments(notBefore);
    await moveOutOfSeasonAssignments(notBefore);
    const dropped = await dropCleanUnheldAssignments();
    await snapDueOnlyToDueDay(notBefore);
    await snapToAllowedDays(notBefore);
    await enforceCapacity(notBefore);
    await applyVacation(notBefore);
    return { duplicates, rolled, dropped };
  } finally {
    unlock();
  }
}

async function applyVacation(day: string) {
  const { house, users, awayIds } = await loadVacationContext(day);
  const winter = await getWinterState();
  const open = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, step: 0 },
    include: { task: { select: { oneOff: true, allowedDays: true, activeMonths: true, winterRule: true } } },
  });
  const dismiss: string[] = [];
  for (const a of open) {
    const person = users.find((u) => u.id === a.userId);
    if (!person) continue;
    const awayToday = awayIds.has(a.userId);
    const awayOnDate = personAway(person, house, a.date);

    if (a.parked) {
      if (!awayToday) {
        const landing = nextActiveDay(a.task, winter, day);
        // Winter mode rules it out right now: leave it parked until that changes.
        if (!landing) continue;
        await relocateOpen(a.id, a.taskId, landing, { parked: false, held: true });
      }
      continue;
    }

    if (!awayOnDate) continue;

    const stay = a.pinned || a.held || a.task.oneOff;
    if (!stay) {
      await prisma.dailyAssignment.delete({ where: { id: a.id } });
      dismiss.push(a.id);
      continue;
    }

    const back = returnDay(person, house, a.date);
    if (back) {
      const from = back > day ? back : day;
      const landing = nextActiveDay(a.task, winter, from);
      if (!landing) {
        await prisma.dailyAssignment.update({ where: { id: a.id }, data: { parked: true, held: true } });
        dismiss.push(a.id);
        continue;
      }
      await relocateOpen(a.id, a.taskId, landing, { held: true, parked: false });
    } else {
      await prisma.dailyAssignment.update({
        where: { id: a.id },
        data: { parked: true, held: true },
      });
    }
    dismiss.push(a.id);
  }
  for (const id of dismiss) await dismissAssignmentNotify(id);
}

/** Move unheld due-only chores onto the day the interval is actually up. */
async function snapDueOnlyToDueDay(fromDate = todayStr(), horizon = 21) {
  const until = format(addDays(parseISO(`${fromDate}T12:00:00`), horizon - 1), "yyyy-MM-dd");
  const open = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, step: 0, pinned: false, held: false, parked: false, task: { dueOnly: true, oneOff: false } },
    include: { task: { select: { lastDoneAt: true, frequencyDays: true, allowedDays: true, activeMonths: true, winterRule: true } } },
  });
  const winter = await getWinterState();
  for (const a of open) {
    const due = dueOnAllowedDay(seasonalLastDone(a.task, fromDate, winter), a.task.frequencyDays, a.task.allowedDays, fromDate);
    const target = due ? nextActiveDay(a.task, winter, due, until) : null;
    if (!target || target === a.date) continue;
    const clash = await prisma.dailyAssignment.findUnique({
      where: { date_taskId_step: { date: target, taskId: a.taskId, step: 0 } },
    });
    if (clash) await prisma.dailyAssignment.delete({ where: { id: a.id } });
    else await prisma.dailyAssignment.update({ where: { id: a.id }, data: { date: target } });
  }
}

async function snapToAllowedDays(fromDate = todayStr()) {
  const open = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, step: 0, parked: false, held: false, task: { oneOff: false } },
    include: { task: { select: { allowedDays: true, activeMonths: true, winterRule: true } } },
  });
  const winter = await getWinterState();
  for (const a of open) {
    if (isAllowedOnDate(a.task.allowedDays, a.date)) continue;
    const from = a.date < fromDate ? fromDate : a.date;
    const target = nextActiveDay(a.task, winter, from);
    if (!target || target === a.date) continue;
    await relocateOpen(a.id, a.taskId, target);
  }
}

function reserveKey(date: string, userId: string, person: PersonCaps) {
  return personWeekendOn(person) && isWeekendDate(date) ? `w:${userId}` : `${date}:${userId}`;
}

async function remainingOnDate(
  date: string,
  userId: string,
  person: PersonCaps,
  reserved: { pts: number; tasks: number },
) {
  if (personWeekendOn(person) && isWeekendDate(date)) {
    const rem = await weekendRemaining(date, userId, person);
    return { pts: rem.pts - reserved.pts, tasks: rem.tasks - reserved.tasks };
  }
  const cap = personCapOnDate(person, date);
  const used = await catalogUseOn(date, userId);
  return { pts: cap.pts - used.pts - reserved.pts, tasks: cap.tasks - used.tasks - reserved.tasks };
}

/** After a reshuffle wipe, seat due-only chores on their due day before filler runs. */
async function placeDueOnlyOnDueDays(fromDate: string, horizon: number, onlyDate?: string) {
  const until = format(addDays(parseISO(`${fromDate}T12:00:00`), horizon - 1), "yyyy-MM-dd");
  const [tasks, users, open, vac] = await Promise.all([
    prisma.task.findMany({
      where: { dueOnly: true, oneOff: false },
      include: { assignableUsers: true },
    }),
    prisma.user.findMany({
      where: { cleaner: false },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        dailyCapacity: true,
        dailyTaskLimit: true,
        weekdayCapacities: true,
        weekdayTaskLimits: true,
        weekendShare: true,
        weekendCapacity: true,
        weekendTaskLimit: true,
        vacationOn: true,
        vacationStart: true,
        vacationEnd: true,
      },
    }),
    prisma.dailyAssignment.findMany({
      where: { completedAt: null },
      select: { taskId: true, date: true, userId: true, order: true },
    }),
    loadVacationContext(fromDate),
  ]);

  const taken = new Set(open.map((a) => a.taskId));
  const lastOrder = new Map<string, number>();
  for (const a of open) {
    const userKey = `${a.date}:${a.userId}`;
    lastOrder.set(userKey, Math.max(lastOrder.get(userKey) ?? -1, a.order));
  }

  const reserved = new Map<string, { pts: number; tasks: number }>();
  const toCreate: Array<{ date: string; userId: string; taskId: string; order: number }> = [];
  const winter = await getWinterState();
  for (const task of tasks) {
    if (taken.has(task.id)) continue;
    const due = dueOnAllowedDay(seasonalLastDone(task, fromDate, winter), task.frequencyDays, task.allowedDays, fromDate);
    let date = due ? nextActiveDay(task, winter, due, until) : null;
    if (!date) continue;

    const mustOver = task.important;
    const difficulty = displayTaskDifficulty(task, dirtAsOfForTask(vac.house, fromDate, task));

    const allowedOn = (day: string) =>
      (task.assignableUsers.length > 0
        ? task.assignableUsers.map((au) => au.userId)
        : users.map((u) => u.id)
      ).filter((uid) => {
        const person = users.find((u) => u.id === uid);
        return person && !personAway(person, vac.house, day);
      });

    let allowed = allowedOn(date);
    if (allowed.length === 0) {
      const pool = task.assignableUsers.length > 0
        ? task.assignableUsers.map((au) => au.userId)
        : users.map((u) => u.id);
      let landing: string | null = null;
      for (const uid of pool) {
        const person = users.find((u) => u.id === uid);
        if (!person) continue;
        const present = nextPresentDay(person, vac.house, date);
        const next = nextActiveDay(task, winter, present);
        if (!next) continue;
        if (!landing || next < landing) landing = next;
      }
      if (!landing) continue;
      date = landing;
      allowed = allowedOn(date);
      if (allowed.length === 0) continue;
    }
    if (onlyDate && date !== onlyDate) continue;

    const pick = async (day: string, ids: string[]) => {
      let bestUser: string | null = null;
      let bestPts = Number.NEGATIVE_INFINITY;
      for (const uid of ids) {
        const person = users.find((u) => u.id === uid);
        if (!person) continue;
        const rem = await remainingOnDate(day, uid, person, reserved.get(reserveKey(day, uid, person)) ?? { pts: 0, tasks: 0 });
        if (!mustOver && (rem.tasks < 1 || rem.pts < difficulty)) continue;
        if (rem.pts > bestPts) {
          bestPts = rem.pts;
          bestUser = uid;
        }
      }
      return bestUser;
    };

    let bestUser = await pick(date, allowed);
    if (!bestUser && !mustOver) {
      const dest = nextActiveDay(
        task,
        winter,
        overflowNextDate(date, allowed.some((uid) => {
          const person = users.find((u) => u.id === uid);
          return person ? personWeekendOn(person) : false;
        })),
      );
      if (dest && dest !== date) {
        date = dest;
        allowed = allowedOn(date);
        bestUser = await pick(date, allowed);
      }
    }
    if (!bestUser) continue;

    const person = users.find((u) => u.id === bestUser);
    const userKey = `${date}:${bestUser}`;
    const order = (lastOrder.get(userKey) ?? -1) + 1;
    lastOrder.set(userKey, order);
    if (person) {
      const key = reserveKey(date, bestUser, person);
      const prev = reserved.get(key) ?? { pts: 0, tasks: 0 };
      reserved.set(key, { pts: prev.pts + difficulty, tasks: prev.tasks + 1 });
    }
    taken.add(task.id);
    toCreate.push({ date, userId: bestUser, taskId: task.id, order });
  }

  if (toCreate.length > 0) {
    await prisma.dailyAssignment.createMany({ data: toCreate });
  }
  return toCreate.length;
}

export async function holdAssignmentOnDate(id: string, date: string, opts?: { respectAllowed?: boolean }) {
  const current = await prisma.dailyAssignment.findUnique({
    where: { id },
    include: { task: { select: { allowedDays: true, activeMonths: true, winterRule: true } } },
  });
  if (!current) return null;
  // Cover and uncover rows are placed by the chore's state, not moved by hand.
  if (current.step > 0) return current;
  const winter = await getWinterState();
  let landing = opts?.respectAllowed === false
    ? date
    : (nextActiveDay(current.task, winter, date) ?? date);
  // Tomorrow / Delay ignore allowed weekdays, but a chore still can't land in a month it's off.
  if (!isInSeason(current.task.activeMonths, landing)) {
    landing = nextActiveDay(current.task, winter, landing, undefined, null) ?? landing;
  }
  if (current.date !== landing) {
    const clash = await prisma.dailyAssignment.findUnique({
      where: { date_taskId_step: { date: landing, taskId: current.taskId, step: 0 } },
    });
    if (clash) {
      await prisma.dailyAssignment.delete({ where: { id } });
      await prisma.dailyAssignment.update({
        where: { id: clash.id },
        data: { held: true, remindAt: null, pinned: current.pinned || clash.pinned },
      });
      return clash;
    }
  }
  const assignment = await prisma.dailyAssignment.update({
    where: { id },
    data: { date: landing, held: true, remindAt: null, pinned: current.pinned },
  });
  return assignment;
}

async function giveAssignmentTo(id: string, date: string, userId: string) {
  const last = await prisma.dailyAssignment.findFirst({
    where: { date, userId, NOT: { id } },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  return prisma.dailyAssignment.update({
    where: { id },
    data: { userId, order: (last?.order ?? -1) + 1 },
  });
}

export async function addTaskToDate(
  taskId: string,
  date: string,
  preferredUserId?: string,
  opts?: { reassign?: boolean },
) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: { assignableUsers: true },
  });
  if (!task) return { ok: false as const, status: 404, reason: "task not found" };
  if (task.oneOff) return { ok: false as const, status: 400, reason: "one-off" };
  if (task.twoStep) {
    // Adding it brings back a skipped night; otherwise the state decides what shows.
    await prisma.dailyAssignment.updateMany({
      where: { taskId, date, step: 1, skippedAt: { not: null } },
      data: { skippedAt: null, held: true },
    });
    await syncTwoStep();
    const assignment = await prisma.dailyAssignment.findFirst({
      where: { taskId, completedAt: null, skippedAt: null, date },
    });
    if (!assignment) return { ok: false as const, status: 409, reason: "This chore has no step to do that day" };
    return { ok: true as const, already: true, assignment };
  }
  const winter = await getWinterState();
  const landing = nextActiveDay(task, winter, date);
  if (!landing) return { ok: false as const, status: 409, reason: "This chore is paused while winter mode is on or off" };

  const people = await prisma.user.findMany({ where: { cleaner: false }, orderBy: { createdAt: "asc" }, select: { id: true } });
  const allowed = task.assignableUsers.length > 0
    ? task.assignableUsers.map((a) => a.userId)
    : people.map((u) => u.id);

  const open = await prisma.dailyAssignment.findFirst({
    where: { taskId, completedAt: null },
  });
  if (open) {
    const moved = await holdAssignmentOnDate(open.id, landing);
    if (!moved) return { ok: false as const, status: 404 as const, reason: "not found" };
    const userId = pickAddAssignee({
      preferredUserId,
      allowedIds: allowed,
      currentUserId: moved.userId,
      reassign: opts?.reassign,
    });
    const assignment = userId && userId !== moved.userId
      ? await giveAssignmentTo(moved.id, landing, userId)
      : moved;
    return { ok: true as const, already: open.date === landing, assignment };
  }

  const existingToday = await prisma.dailyAssignment.findUnique({
    where: { date_taskId_step: { date: landing, taskId, step: 0 } },
  });
  if (existingToday) {
    const userId = pickAddAssignee({
      preferredUserId,
      allowedIds: allowed,
      currentUserId: existingToday.userId,
      reassign: opts?.reassign,
    });
    const assignment = userId && userId !== existingToday.userId
      ? await giveAssignmentTo(existingToday.id, landing, userId)
      : existingToday;
    return { ok: true as const, already: true, assignment };
  }

  const userId = pickAddAssignee({ preferredUserId, allowedIds: allowed });
  if (!userId) return { ok: false as const, status: 422, reason: "no people to assign to" };

  const last = await prisma.dailyAssignment.findFirst({
    where: { date: landing, userId },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  const created = await prisma.dailyAssignment.create({
    data: { date: landing, taskId, userId, order: (last?.order ?? -1) + 1, held: true },
  });
  return { ok: true as const, already: false, assignment: created };
}

export async function createOneOff(opts: {
  name: string;
  userId: string;
  difficulty: number;
  date: string;
}) {
  const name = opts.name.trim();
  if (!name) return { ok: false as const, status: 400, reason: "name required" };
  const user = await prisma.user.findUnique({ where: { id: opts.userId }, select: { id: true } });
  if (!user) return { ok: false as const, status: 404, reason: "person not found" };
  const difficulty = Math.min(3, Math.max(1, Math.round(Number(opts.difficulty) || 1)));

  const last = await prisma.dailyAssignment.findFirst({
    where: { date: opts.date, userId: opts.userId },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  const task = await prisma.task.create({
    data: {
      name,
      oneOff: true,
      difficulty,
      frequencyDays: 1,
      assignments: {
        create: {
          date: opts.date,
          userId: opts.userId,
          order: (last?.order ?? -1) + 1,
          held: true,
        },
      },
    },
  });
  return { ok: true as const, taskId: task.id };
}

export async function runDailyAssignment(
  dateStr?: string,
  householdToday = todayStr(),
  opts?: { prepare?: boolean },
) {
  const date = dateStr ?? householdToday;
  const targetDate = new Date(date + "T12:00:00"); // noon to avoid DST edge cases
  if (opts?.prepare !== false) await prepareAssignments(householdToday);
  const vac = await loadVacationContext(date);
  const winter = await getWinterState();

  const [tasks, users, existing, openElsewhere] = await Promise.all([
    prisma.task.findMany({
      where: { oneOff: false, twoStep: false },
      include: { assignableUsers: { include: { user: true } } },
    }),
    prisma.user.findMany({ where: { cleaner: false }, orderBy: { createdAt: "asc" } }),
    prisma.dailyAssignment.findMany({
      where: { date, parked: false, skippedAt: null, step: { not: 2 } },
      include: { task: { select: { difficulty: true, lastDoneAt: true, frequencyDays: true, oneOff: true, dueOnly: true, addonName: true, addonFrequencyDays: true, addonPoints: true, addonLastDoneAt: true, addon2Name: true, addon2FrequencyDays: true, addon2Points: true, addon2LastDoneAt: true } } },
    }),
    prisma.dailyAssignment.findMany({
      where: { completedAt: null, date: { not: date } },
      select: { taskId: true },
    }),
  ]);

  const alreadyAssignedIds = new Set(existing.map((a) => a.taskId));
  const blockedIds = new Set(openElsewhere.map((a) => a.taskId));

  const eligible = tasks
    .filter((t) => !alreadyAssignedIds.has(t.id) && !blockedIds.has(t.id))
    .filter((t) => isAllowedOnDate(t.allowedDays, date))
    .filter((t) => isChoreActive(t, date, winter))
    .map((t) => {
      const asOf = dirtAsOfForTask(vac.house, date, t);
      return {
        task: t,
        dirt: dirtinessRatio(seasonalLastDone(t, date, winter), t.frequencyDays, asOf),
        exclusive: t.assignableUsers.length === 1,
        important: t.important,
        asOf,
      };
    })
    .filter(({ task, asOf }) => isTaskEligible(withSeasonalDirt(task, date, winter), asOf))
    .sort((a, b) => {
      if (a.important !== b.important) return a.important ? -1 : 1;
      if (a.exclusive !== b.exclusive) return a.exclusive ? -1 : 1;
      return b.dirt - a.dirt;
    });

  if (eligible.length === 0) {
    await enforceCapacity(date, 1);
    return { assigned: 0 };
  }

  const capacityLeft = new Map<string, number>();
  const slotsLeft = new Map<string, number>();
  for (const user of users) {
    if (personAway(user, vac.house, date)) {
      capacityLeft.set(user.id, 0);
      slotsLeft.set(user.id, 0);
      continue;
    }
    if (personWeekendOn(user) && isWeekendDate(date)) {
      const rem = await weekendRemaining(date, user.id, user);
      capacityLeft.set(user.id, rem.pts);
      slotsLeft.set(user.id, rem.tasks);
    } else {
      const cap = personCapOnDate(user, date);
      capacityLeft.set(user.id, cap.pts);
      slotsLeft.set(user.id, cap.tasks);
    }
  }
  const orderCounters = new Map<string, number>(users.map((u) => [u.id, 0]));
  for (const a of existing) {
    const owner = users.find((u) => u.id === a.userId);
    if (!(owner && personWeekendOn(owner) && isWeekendDate(date))) {
      capacityLeft.set(a.userId, (capacityLeft.get(a.userId) ?? 0) - displayTaskDifficulty(a.task, targetDate));
      slotsLeft.set(a.userId, (slotsLeft.get(a.userId) ?? 0) - 1);
    }
    orderCounters.set(a.userId, (orderCounters.get(a.userId) ?? 0) + 1);
  }

  const toCreate: Array<{ date: string; userId: string; taskId: string; order: number }> = [];

  const pickUser = (task: (typeof eligible)[number]["task"], allowOver: boolean) => {
    const assignableUserIds =
      task.assignableUsers.length > 0
        ? task.assignableUsers.map((au: { userId: string }) => au.userId)
        : users.map((u) => u.id);
    const difficulty = displayTaskDifficulty(task, targetDate);
    const present = assignableUserIds.filter((uid) => !vac.awayIds.has(uid));
    const under = present.filter((uid) => {
      const cap = capacityLeft.get(uid) ?? 0;
      const slots = slotsLeft.get(uid) ?? 0;
      return slots >= 1 && cap >= difficulty;
    });
    const pool = under.length > 0 ? under : allowOver ? present : [];

    let bestUser: string | null = null;
    let bestCapacity = Number.NEGATIVE_INFINITY;
    for (const uid of pool) {
      const cap = capacityLeft.get(uid) ?? 0;
      if (cap > bestCapacity) {
        bestCapacity = cap;
        bestUser = uid;
      }
    }
    return bestUser;
  };

  const place = (items: typeof eligible, allowOver: boolean) => {
    for (const { task } of items) {
      const bestUser = pickUser(task, allowOver);
      if (!bestUser) continue;
      const difficulty = displayTaskDifficulty(task, targetDate);
      capacityLeft.set(bestUser, (capacityLeft.get(bestUser) ?? 0) - difficulty);
      slotsLeft.set(bestUser, (slotsLeft.get(bestUser) ?? 0) - 1);
      const order = orderCounters.get(bestUser) ?? 0;
      orderCounters.set(bestUser, order + 1);
      toCreate.push({ date, userId: bestUser, taskId: task.id, order });
    }
  };

  place(eligible.filter((e) => e.important), true);
  place(eligible.filter((e) => !e.important), false);

  if (toCreate.length > 0) {
    await prisma.dailyAssignment.createMany({ data: toCreate });
  }
  await enforceCapacity(date, 1);

  return { assigned: toCreate.length };
}

export type NotifyAttempt = {
  taskName: string;
  service: string;
  url: string;
  ok: boolean;
  status: number;
  detail: string;
};

async function logNotify(entry: {
  ok: boolean;
  userName: string;
  summary: string;
  detail?: string;
}) {
  console[entry.ok ? "log" : "error"](`[notify] ${entry.userName}: ${entry.summary}${entry.detail ? ` — ${entry.detail}` : ""}`);
  await appendIntegrationLog({ kind: "notify", ...entry });
}

function parseNotifyTags(raw: string | null | undefined) {
  return (raw ?? "").split(",").map((t) => t.trim()).filter(Boolean);
}

/** Ask HA to drop this assignment's banner on whoever still has the tag. */
export async function dismissAssignmentNotify(assignmentId: string) {
  try {
    const assignment = await prisma.dailyAssignment.findUnique({
      where: { id: assignmentId },
      select: { id: true, taskId: true, userId: true },
    });
    if (!assignment) return;
    const ha = haConfig();
    if (!ha) return;

    const people = await prisma.user.findMany({
      where: { haNotifyTarget: { not: "" } },
      select: { id: true, haNotifyTarget: true, notifyTags: true },
    });
    const drop = [assignment.id, assignment.taskId];
    const targets = people.filter((user) => {
      const tags = parseNotifyTags(user.notifyTags);
      return user.id === assignment.userId || drop.some((tag) => tags.includes(tag));
    });
    if (targets.length === 0) return;

    const catalog = await listHaNotifyCatalog(ha);
    if (!catalog.reachable) return;

    for (const user of targets) {
      const resolved = resolveNotifyTarget(user.haNotifyTarget, catalog);
      if (!resolved.ok) continue;
      await clearPhoneNotifications(ha, resolved.service, drop);
      const next = parseNotifyTags(user.notifyTags).filter((tag) => !drop.includes(tag));
      await prisma.user.update({ where: { id: user.id }, data: { notifyTags: next.join(",") } });
    }
  } catch (err) {
    console.error("[notify] dismiss failed", err);
  }
}

async function clearPhoneNotifications(
  ha: NonNullable<ReturnType<typeof haConfig>>,
  service: string,
  tags: string[],
) {
  const unique = [...new Set(tags)];
  for (const tag of unique) {
    await postNotify(ha, service, {
      message: "clear_notification",
      data: { tag },
    });
  }
  return unique.length;
}

export async function sendNotificationsForUser(
  userId: string,
  date = todayStr(),
  onlyIds?: string[],
  opts?: { replace?: boolean },
) {
  const replace = opts?.replace === true;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { ok: false as const, reason: "person not found", sent: 0, cleared: 0, attempts: [] as NotifyAttempt[] };
  const vac = await loadVacationContext(date);
  if (personAway(user, vac.house, date)) {
    if (replace) {
      const haSkip = haConfig();
      if (haSkip && user.haNotifyTarget) {
        const catalog = await listHaNotifyCatalog(haSkip);
        const resolved = catalog.reachable ? resolveNotifyTarget(user.haNotifyTarget, catalog) : null;
        if (resolved?.ok) {
          await clearPhoneNotifications(haSkip, resolved.service, parseNotifyTags(user.notifyTags));
        }
      }
      await prisma.user.update({ where: { id: user.id }, data: { notifyTags: "" } });
    }
    return { ok: true as const, sent: 0, cleared: 0, reason: `${user.name} is away`, attempts: [] as NotifyAttempt[] };
  }

  const ha = haConfig();
  if (!ha) {
    await logNotify({ ok: false, userName: "", summary: "HA_URL or HA_TOKEN is not set" });
    return { ok: false as const, reason: "HA_URL or HA_TOKEN is not set", sent: 0, cleared: 0, attempts: [] as NotifyAttempt[] };
  }
  if (!user.haNotifyTarget) {
    await logNotify({ ok: false, userName: user.name, summary: `${user.name} has no HA notify target` });
    return { ok: false as const, reason: `${user.name} has no HA notify target`, sent: 0, cleared: 0, attempts: [] as NotifyAttempt[] };
  }

  const catalog = await listHaNotifyCatalog(ha);
  if (!catalog.reachable) {
    const reason = catalog.error ?? "Home Assistant is unreachable";
    await logNotify({ ok: false, userName: user.name, summary: reason, detail: ha.url });
    return { ok: false as const, reason, sent: 0, cleared: 0, attempts: [] as NotifyAttempt[] };
  }

  const resolved = resolveNotifyTarget(user.haNotifyTarget, catalog);
  if (!resolved.ok) {
    const reason = resolved.hint ?? `unknown notify target ${user.haNotifyTarget}`;
    await logNotify({
      ok: false,
      userName: user.name,
      summary: reason,
      detail: `stored ${user.haNotifyTarget}\nservices ${catalog.services.map((s) => `notify.${s}`).join(", ")}\nentities ${catalog.entities.join(", ")}`,
    });
    return { ok: false as const, reason, sent: 0, cleared: 0, attempts: [] as NotifyAttempt[] };
  }

  const assignments = await prisma.dailyAssignment.findMany({
    where: {
      userId: user.id,
      completedAt: null,
      parked: false,
      skippedAt: null,
      ...(onlyIds ? { id: { in: onlyIds } } : {
        date,
        OR: [{ remindAt: null }, { remindAt: { lte: new Date() } }],
      }),
    },
    include: { task: { include: { room: true } } },
    orderBy: { order: "asc" },
  });
  const winter = await getWinterState();
  const clock = format(new Date(), "HH:mm");
  // Uncovering is offered whatever the season says, so nothing stays covered.
  const inSeason = assignments.filter((a) => (a.task.oneOff || a.step === 2 || isChoreActive(a.task, a.date, winter))
    && (Boolean(onlyIds) || inDayList(notifyTimeFor(a.task, a.step), replace, clock)));
  assignments.splice(0, assignments.length, ...inSeason);
  assignments.sort((a, b) => {
    const aImp = a.task.important ? 1 : 0;
    const bImp = b.task.important ? 1 : 0;
    if (aImp !== bImp) return bImp - aImp;
    return a.order - b.order;
  });

  // iOS rarely honors clear_notification (the app has to wake). Same-tag
  // replace is what actually updates a banner. Keep assignment.id as the tag
  // so a resend overwrites this morning's notifies instead of stacking.
  let cleared = 0;
  if (replace) {
    const keep = new Set(assignments.map((a) => a.id));
    const leftovers = [
      ...parseNotifyTags(user.notifyTags),
      ...assignments.map((a) => a.taskId),
    ].filter((tag) => !keep.has(tag));
    cleared = await clearPhoneNotifications(ha, resolved.service, leftovers);
    if (cleared > 0) {
      await logNotify({
        ok: true,
        userName: user.name,
        summary: `asked HA to dismiss ${cleared} leftover notify tag${cleared === 1 ? "" : "s"} for ${user.name}`,
      });
    }
  }

  if (assignments.length === 0) {
    if (replace) {
      await prisma.user.update({ where: { id: user.id }, data: { notifyTags: "" } });
      await logNotify({ ok: true, userName: user.name, summary: `cleared ${user.name}'s notifies — nothing on ${date}` });
      return { ok: true as const, sent: 0, cleared, reason: `cleared ${user.name}'s notifies — nothing on today's list`, attempts: [] as NotifyAttempt[] };
    }
    await logNotify({ ok: false, userName: user.name, summary: `${user.name} has no open tasks on ${date}` });
    return { ok: false as const, reason: `${user.name} has no open tasks on ${date}`, sent: 0, cleared, attempts: [] as NotifyAttempt[] };
  }

  const errors: string[] = [];
  const attempts: NotifyAttempt[] = [];
  let sent = 0;
  const sentIds: string[] = [];

  for (const assignment of assignments) {
    const difficulty = ["", "quick", "medium", "big job"][displayTaskDifficulty(assignment.task)];
    const taskName = assignment.step ? stepName(assignment.task, assignment.step) : displayTaskName(assignment.task);
    const message = assignment.step === 2
      ? `${stateLine(assignment.task)} · tap Done when finished`
      : assignment.step === 1
        ? "Tap Done when finished, or Skip for today"
        : `${difficulty} · tap an action below`;
    const tag = assignment.id;
    const base = {
      title: assignment.task.room ? `${assignment.task.room.name}: ${taskName}` : taskName,
      message,
    };
    // Short action ids — iOS / companion historically cap identifiers around 32 chars.
    // cuid() is 25. DONE_ + id = 30, DEFER_ + id = 31, DELAY_ + id = 31.
    const withActions = {
      ...base,
      data: {
        tag,
        apns_headers: { "apns-collapse-id": tag },
        sweepyUserId: user.id,
        action_data: { sweepyUserId: user.id },
        actions: assignment.step === 1
          ? [
            { action: `DONE_${assignment.id}`, title: "Done" },
            { action: `SKIP_${assignment.id}`, title: "Skip" },
          ]
          : [
            { action: `DONE_${assignment.id}`, title: "Done" },
            ...(assignment.step === 2 ? [] : [{ action: `DEFER_${assignment.id}`, title: "Tomorrow" }]),
            { action: `DELAY_${assignment.id}`, title: "Delay" },
          ],
      },
    };
    try {
      let result = await postNotify(ha, resolved.service, withActions);
      if (!result.ok && result.status === 400) {
        result = await postNotify(ha, resolved.service, base);
      }
      const detail = result.ok
        ? (resolved.hint ?? `notify.${resolved.service}`)
        : `${result.status} ${result.body.slice(0, 240)}`;
      const attempt: NotifyAttempt = {
        taskName,
        service: `notify.${resolved.service}`,
        url: result.url,
        ok: result.ok,
        status: result.status,
        detail,
      };
      attempts.push(attempt);
      await logNotify({
        ok: result.ok,
        userName: user.name,
        summary: result.ok ? `${taskName} → notify.${resolved.service}` : `${taskName}: HA ${result.status}`,
        detail: `${result.url}\nstored ${user.haNotifyTarget}\n${detail}`,
      });
      if (!result.ok) {
        errors.push(`${taskName}: HA ${result.status} notify.${resolved.service} ${result.body.slice(0, 160)}`);
        continue;
      }
      sent++;
      sentIds.push(assignment.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      attempts.push({ taskName, service: `notify.${resolved.service}`, url: "", ok: false, status: 0, detail: msg });
      await logNotify({ ok: false, userName: user.name, summary: `${taskName}: ${msg}` });
      errors.push(`${taskName}: ${msg}`);
    }
  }

  const previous = parseNotifyTags(user.notifyTags);
  const nextTags = onlyIds && !replace
    ? [...new Set([...previous, ...sentIds])]
    : sentIds;
  await prisma.user.update({ where: { id: user.id }, data: { notifyTags: nextTags.join(",") } });

  return { ok: errors.length === 0, sent, cleared, reason: errors[0] ?? resolved.hint, errors, attempts };
}

export async function sendDueReminders() {
  const due = await prisma.dailyAssignment.findMany({
    where: { completedAt: null, remindAt: { lte: new Date() } },
    select: { id: true, userId: true },
  });
  for (const a of due) {
    const result = await sendNotificationsForUser(a.userId, todayStr(), [a.id]);
    if (result.sent > 0) {
      await prisma.dailyAssignment.update({
        where: { id: a.id },
        data: { remindAt: null },
      });
    }
  }
}

/** Chores with their own notification time, including cover and uncover steps. */
export async function sendTimedTaskNotifications(timeStr: string) {
  await syncTwoStep();
  const day = todayStr();
  const rows = await prisma.dailyAssignment.findMany({
    where: {
      date: day,
      completedAt: null,
      parked: false,
      skippedAt: null,
      remindAt: null,
      OR: [{ step: { gt: 0 } }, { task: { notifyAt: { not: "" } } }],
    },
    include: { task: true },
  });
  const due = rows.filter((row) => notifyTimeFor(row.task, row.step) === timeStr);
  if (due.length === 0) return;
  const vac = await loadVacationContext(day);
  const users = await prisma.user.findMany({
    where: { id: { in: due.map((r) => r.userId) }, cleaner: false, haNotifyTarget: { not: "" } },
  });
  for (const user of users) {
    if (personAway(user, vac.house, day)) continue;
    const ids = due.filter((r) => r.userId === user.id).map((r) => r.id);
    const result = await sendNotificationsForUser(user.id, day, ids);
    console.log(`[notify] chore time ${timeStr} ${user.name}: sent ${result.sent}${result.reason ? ` (${result.reason})` : ""}`);
  }
}

export async function sendNotificationsForTime(timeStr: string) {
  const users = await prisma.user.findMany({
    where: { cleaner: false, notifyTime: timeStr, haNotifyTarget: { not: "" } },
  });
  if (users.length === 0) return;

  const ha = haConfig();
  if (!ha) {
    console.warn("[notify] skipped — HA_URL or HA_TOKEN is not set");
    return;
  }

  const vac = await loadVacationContext(todayStr());
  for (const user of users) {
    if (personAway(user, vac.house, todayStr())) continue;
    const result = await sendNotificationsForUser(user.id);
    console.log(`[notify] ${timeStr} ${user.name}: sent ${result.sent}${result.reason ? ` (${result.reason})` : ""}`);
  }
}

export async function sendNudgesForTime(timeStr: string) {
  const users = await prisma.user.findMany({
    where: { cleaner: false, nudgeTime: timeStr, haNotifyTarget: { not: "" } },
  });
  if (users.length === 0) return;

  const ha = haConfig();
  if (!ha) {
    console.warn("[notify] nudge skipped — HA_URL or HA_TOKEN is not set");
    return;
  }

  const day = todayStr();
  const vac = await loadVacationContext(day);
  for (const user of users) {
    if (!user.nudgeTime || user.nudgeTime === user.notifyTime) continue;
    if (personAway(user, vac.house, day)) continue;
    const result = await sendNotificationsForUser(user.id, day, undefined, { replace: true });
    console.log(`[notify] nudge ${timeStr} ${user.name}: sent ${result.sent}${result.reason ? ` (${result.reason})` : ""}`);
  }
}
