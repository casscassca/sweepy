import { format } from "date-fns";
import { laterInstant } from "./dates";
import { completionLayers, previousLayerStamp, reopenAssignmentAfterUndo, type CleanerLayer } from "./cleaner";
import { publishHaMqttTaskEvent, scheduleHaMqttSync } from "./ha-mqtt";
import {
  isFilterAddonTask,
  previousFilterLastDone,
  syncRfidDesiccantOnFilterComplete,
} from "./petlibro";
import { prisma } from "./prisma";
import { STEP_LAYERS } from "./two-step";
import { completeNextStep, completeStep, uncompleteStepLog } from "./two-step-db";
import { addTaskToDate, dismissAssignmentNotify, holdAssignmentOnDate } from "./scheduler";

export async function completeAssignment(opts: {
  assignmentId: string;
  completedById?: string | null;
  completedAt: Date;
  date?: string;
  layers?: CleanerLayer[] | null;
}) {
  let id = opts.assignmentId;
  const current = await prisma.dailyAssignment.findUnique({ where: { id } });
  if (!current) return { ok: false as const, status: 404 as const, reason: "not found" };
  if (current.step > 0) return completeStep({ assignmentId: id, completedById: opts.completedById, completedAt: opts.completedAt });
  const onlyAddon = Boolean(opts.layers?.length) && !opts.layers?.includes("base");
  if (current.completedAt && !onlyAddon) return { ok: true as const, assignment: current, alreadyDone: true as const };

  if (opts.date && opts.date !== current.date) {
    const moved = await holdAssignmentOnDate(id, opts.date, { respectAllowed: false });
    if (!moved) return { ok: false as const, status: 404 as const, reason: "not found" };
    if (moved.completedAt) return { ok: true as const, assignment: moved, alreadyDone: true as const };
    id = moved.id;
  }

  const completedById = typeof opts.completedById === "string" && opts.completedById
    ? opts.completedById
    : null;

  const task = await prisma.task.findUnique({ where: { id: current.taskId } });
  const layers = task ? completionLayers(task, opts.completedAt, opts.layers) : ["base" as const];
  const includeBase = layers.includes("base");

  let assignment = current;
  if (includeBase && !current.completedAt) {
    assignment = await prisma.dailyAssignment.update({
      where: { id },
      data: {
        completedAt: opts.completedAt,
        completedById,
        remindAt: null,
        ...(completedById ? { userId: completedById } : {}),
      },
    });
    void dismissAssignmentNotify(opts.assignmentId);
    if (assignment.id !== opts.assignmentId) void dismissAssignmentNotify(assignment.id);
    void publishHaMqttTaskEvent({
      kind: "completed",
      taskId: assignment.taskId,
      completedAt: opts.completedAt,
      userId: assignment.userId,
      completedById,
    });
  }

  if (task) {
    await prisma.task.update({
      where: { id: task.id },
      data: {
        ...(layers.includes("base") && { lastDoneAt: laterInstant(task.lastDoneAt, opts.completedAt) }),
        ...(layers.includes("addon") && { addonLastDoneAt: laterInstant(task.addonLastDoneAt, opts.completedAt) }),
        ...(layers.includes("addon2") && { addon2LastDoneAt: laterInstant(task.addon2LastDoneAt, opts.completedAt) }),
      },
    });
    const userId = assignment.userId;
    for (const layer of layers) {
      await prisma.completionLog.create({
        data: {
          taskId: task.id,
          userId,
          completedById,
          completedAt: opts.completedAt,
          layer,
        },
      });
    }
    if (layers.includes("addon2")) void syncRfidDesiccantOnFilterComplete(task, opts.completedAt);
  }

  scheduleHaMqttSync();
  return { ok: true as const, assignment };
}

/** Mark a catalog chore done from any page — uses the open assignment if there is one. */
export async function completeTask(opts: {
  taskId: string;
  completedById?: string | null;
  completedAt: Date;
  date?: string;
  layers?: CleanerLayer[] | null;
}) {
  const task = await prisma.task.findUnique({ where: { id: opts.taskId } });
  if (task?.twoStep) return completeNextStep(opts);
  const layers = task ? completionLayers(task, opts.completedAt, opts.layers) : ["base" as const];
  if (task && !layers.includes("base")) {
    const open = await prisma.dailyAssignment.findFirst({
      where: { taskId: task.id, completedAt: null },
      orderBy: { date: "asc" },
    });
    const userId = opts.completedById || open?.userId;
    if (!userId) return { ok: false as const, status: 422 as const, reason: "no one to credit" };
    await prisma.task.update({
      where: { id: task.id },
      data: {
        ...(layers.includes("addon") && { addonLastDoneAt: laterInstant(task.addonLastDoneAt, opts.completedAt) }),
        ...(layers.includes("addon2") && { addon2LastDoneAt: laterInstant(task.addon2LastDoneAt, opts.completedAt) }),
      },
    });
    for (const layer of layers) {
      await prisma.completionLog.create({
        data: {
          taskId: task.id,
          userId,
          completedById: opts.completedById ?? null,
          completedAt: opts.completedAt,
          layer,
        },
      });
    }
    if (layers.includes("addon2")) void syncRfidDesiccantOnFilterComplete(task, opts.completedAt);
    scheduleHaMqttSync();
    return { ok: true as const, assignment: open };
  }
  const date = opts.date ?? format(opts.completedAt, "yyyy-MM-dd");
  const placed = await addTaskToDate(opts.taskId, date, opts.completedById ?? undefined);
  if (!placed.ok) return placed;
  if (!placed.assignment) return { ok: false as const, status: 404 as const, reason: "not found" };
  if (placed.assignment.completedAt) return { ok: true as const, assignment: placed.assignment };
  return completeAssignment({
    assignmentId: placed.assignment.id,
    completedById: opts.completedById,
    completedAt: opts.completedAt,
    date,
    layers,
  });
}

export async function uncompleteTask(taskId: string) {
  const latest = await prisma.completionLog.findFirst({
    where: { taskId, layer: { notIn: ["addon", "addon2"] } },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
  });
  if (!latest) return { ok: true as const };
  return uncompleteFromLog(latest.id);
}

export async function uncompleteFromLog(logId: string) {
  const log = await prisma.completionLog.findUnique({ where: { id: logId } });
  if (!log) return { ok: true as const };
  if (STEP_LAYERS.includes(log.layer)) return uncompleteStepLog(log);

  const logs = await prisma.completionLog.findMany({
    where: { taskId: log.taskId },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
  });
  const layer = (log.layer === "addon" || log.layer === "addon2" ? log.layer : "base") as CleanerLayer;
  const task = await prisma.task.findUnique({ where: { id: log.taskId } });
  const mopped = layer === "base" && task?.addonLastDoneAt
    && Math.abs(task.addonLastDoneAt.getTime() - log.completedAt.getTime()) < 5000;
  const stacked = layer === "base" && task?.addon2LastDoneAt
    && Math.abs(task.addon2LastDoneAt.getTime() - log.completedAt.getTime()) < 5000;
  const older = logs.filter((row) => row.id !== log.id);
  const previous = older.find((row) => row.layer !== "addon" && row.layer !== "addon2") ?? null;
  const layerStamp = previousLayerStamp(
    logs.map((row) => ({ id: row.id, completedAt: row.completedAt, layer: row.layer })),
    log.id,
    layer,
  );
  const newestOfLayer = logs.find((row) => layer === "base"
    ? row.layer !== "addon" && row.layer !== "addon2"
    : row.layer === layer);
  const isLatest = newestOfLayer?.id === log.id;
  const previousFilter = task && isFilterAddonTask(task)
    ? previousFilterLastDone(
      [...older].reverse().map((row) => row.completedAt),
      task.addon2FrequencyDays,
    )
    : previous?.completedAt ?? null;

  await prisma.completionLog.delete({ where: { id: log.id } });

  if (isLatest && layer === "addon") {
    await prisma.task.update({
      where: { id: log.taskId },
      data: { addonLastDoneAt: layerStamp },
    });
  } else if (isLatest && layer === "addon2") {
    await prisma.task.update({
      where: { id: log.taskId },
      data: { addon2LastDoneAt: layerStamp },
    });
  } else if (isLatest) {
    await prisma.task.update({
      where: { id: log.taskId },
      data: {
        lastDoneAt: previous?.completedAt ?? null,
        ...(mopped && { addonLastDoneAt: null }),
        ...(stacked && { addon2LastDoneAt: previousFilter }),
      },
    });
  }

  const date = format(log.completedAt, "yyyy-MM-dd");
  const byDate = await prisma.dailyAssignment.findUnique({
    where: { date_taskId_step: { date, taskId: log.taskId, step: 0 } },
  });
  let assignment = byDate?.completedAt ? byDate : null;
  if (!assignment) {
    const done = await prisma.dailyAssignment.findMany({
      where: { taskId: log.taskId, completedAt: { not: null } },
    });
    const doneAt = log.completedAt.getTime();
    assignment = done.find((a) => a.completedAt && Math.abs(a.completedAt.getTime() - doneAt) < 5000) ?? null;
  }
  if (assignment && isLatest && layer === "base") {
    const assignee = await prisma.user.findUnique({
      where: { id: assignment.userId },
      select: { cleaner: true },
    });
    if (reopenAssignmentAfterUndo(Boolean(assignee?.cleaner))) {
      await prisma.dailyAssignment.update({
        where: { id: assignment.id },
        data: { completedAt: null, completedById: null },
      });
    } else {
      await prisma.dailyAssignment.delete({ where: { id: assignment.id } });
    }
  }

  scheduleHaMqttSync();
  return { ok: true as const };
}

export async function uncompleteAssignment(assignmentId: string) {
  const assignment = await prisma.dailyAssignment.findUnique({
    where: { id: assignmentId },
  });
  if (!assignment?.completedAt) return { ok: true as const };
  if (assignment.step > 0) {
    const stepLogs = await prisma.completionLog.findMany({
      where: { taskId: assignment.taskId, layer: { in: assignment.step === 2 ? ["step2"] : ["step1", "step1x"] } },
    });
    const at = assignment.completedAt.getTime();
    const log = stepLogs.find((row) => Math.abs(row.completedAt.getTime() - at) < 5000);
    return log ? uncompleteFromLog(log.id) : { ok: true as const };
  }

  const logs = await prisma.completionLog.findMany({
    where: { taskId: assignment.taskId },
    orderBy: { completedAt: "desc" },
  });
  const doneAt = assignment.completedAt.getTime();
  const match = logs.find((log) => Math.abs(log.completedAt.getTime() - doneAt) < 5000) ?? logs[0];
  if (match) return uncompleteFromLog(match.id);

  const assignee = await prisma.user.findUnique({
    where: { id: assignment.userId },
    select: { cleaner: true },
  });
  if (reopenAssignmentAfterUndo(Boolean(assignee?.cleaner))) {
    await prisma.dailyAssignment.update({
      where: { id: assignmentId },
      data: { completedAt: null, completedById: null },
    });
  } else {
    await prisma.dailyAssignment.delete({ where: { id: assignmentId } });
  }
  scheduleHaMqttSync();
  return { ok: true as const };
}
