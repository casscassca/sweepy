import { addHours } from "date-fns";
import { addCalendarDays, calendarDayStr } from "./dates";
import { prisma } from "./prisma";
import { completeAssignment } from "./complete";
import { appendIntegrationLog } from "./integration-log";
import { ignoreNotifyAction, parseNotifyAction } from "./notify-action";
import { dismissAssignmentNotify, holdAssignmentOnDate } from "./scheduler";
import { skipStep } from "./two-step-db";

export type { NotifyActionKind } from "./notify-action";
export { parseNotifyAction } from "./notify-action";

const DELAY_HOURS = 3;

export async function applyNotifyAction(opts: {
  action: string;
  actorId?: string;
  source: "webhook" | "ha-event";
}) {
  if (ignoreNotifyAction(opts.action, opts.source)) {
    return { ok: false as const, status: 400, reason: "unknown action" };
  }

  const parsed = parseNotifyAction(opts.action);
  if (!parsed) {
    await appendIntegrationLog({
      kind: "webhook",
      ok: false,
      summary: "unknown notify action",
      detail: `${opts.source}: ${opts.action || "(empty)"}`,
    });
    return { ok: false as const, status: 400, reason: "unknown action" };
  }

  const assignment = await prisma.dailyAssignment.findUnique({
    where: { id: parsed.assignmentId },
    include: { task: true, user: true },
  });
  if (!assignment) {
    await appendIntegrationLog({
      kind: "webhook",
      ok: false,
      summary: `${parsed.kind}: assignment not found`,
      detail: opts.action,
    });
    return { ok: false as const, status: 404, reason: "not found" };
  }

  const actorId = opts.actorId ?? assignment.userId;
  const actor = await prisma.user.findUnique({ where: { id: actorId } });
  const actorName = actor?.name ?? assignment.user.name;

  if (parsed.kind === "done") {
    if (assignment.completedAt) {
      void dismissAssignmentNotify(assignment.id);
      await appendIntegrationLog({
        kind: "webhook",
        ok: true,
        userName: actorName,
        summary: `${actorName} tapped Done on ${assignment.task.name} — already complete`,
        detail: opts.source,
      });
      return { ok: true as const, alreadyDone: true };
    }
    const completed = await completeAssignment({
      assignmentId: assignment.id,
      completedById: actorId,
      completedAt: new Date(),
    });
    if (!completed.ok) {
      await appendIntegrationLog({
        kind: "webhook",
        ok: false,
        userName: actorName,
        summary: `${actorName} could not mark ${assignment.task.name} done`,
        detail: completed.reason,
      });
      return completed;
    }
    if ("alreadyDone" in completed && completed.alreadyDone) {
      void dismissAssignmentNotify(assignment.id);
      await appendIntegrationLog({
        kind: "webhook",
        ok: true,
        userName: actorName,
        summary: `${actorName} tapped Done on ${assignment.task.name} — already complete`,
        detail: opts.source,
      });
      return { ok: true as const, alreadyDone: true };
    }
    await appendIntegrationLog({
      kind: "webhook",
      ok: true,
      userName: actorName,
      summary: `${actorName} marked ${assignment.task.name} done`,
      detail: opts.source,
    });
    return { ok: true as const, completedBy: actorName };
  }

  if (assignment.completedAt) {
    return { ok: true as const, alreadyDone: true };
  }

  if (parsed.kind === "skip") {
    const skipped = await skipStep(assignment.id);
    await appendIntegrationLog({
      kind: "webhook",
      ok: skipped.ok,
      userName: actorName,
      summary: skipped.ok ? `${actorName} skipped ${assignment.task.name}` : `${actorName} could not skip ${assignment.task.name}`,
      detail: opts.source,
    });
    return skipped;
  }

  if (parsed.kind === "tomorrow") {
    const tomorrow = addCalendarDays(calendarDayStr(new Date()), 1);
    await dismissAssignmentNotify(assignment.id);
    const moved = await holdAssignmentOnDate(assignment.id, tomorrow, { respectAllowed: false });
    if (!moved) {
      await appendIntegrationLog({
        kind: "webhook",
        ok: false,
        userName: actorName,
        summary: `${actorName} could not move ${assignment.task.name} to tomorrow`,
        detail: opts.source,
      });
      return { ok: false as const, status: 404, reason: "not found" };
    }
    await appendIntegrationLog({
      kind: "webhook",
      ok: true,
      userName: actorName,
      summary: `${actorName} moved ${assignment.task.name} to tomorrow`,
      detail: opts.source,
    });
    return { ok: true as const, deferred: true };
  }

  const remindAt = addHours(new Date(), DELAY_HOURS);
  await dismissAssignmentNotify(assignment.id);
  await prisma.dailyAssignment.update({
    where: { id: assignment.id },
    data: { remindAt },
  });
  await appendIntegrationLog({
    kind: "webhook",
    ok: true,
    userName: actorName,
    summary: `${actorName} delayed ${assignment.task.name} for ${DELAY_HOURS} hours`,
    detail: opts.source,
  });
  return { ok: true as const, later: true, remindAt: remindAt.toISOString() };
}
