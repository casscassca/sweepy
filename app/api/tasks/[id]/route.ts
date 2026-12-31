import { NextResponse } from "next/server";
import { addonFields } from "@/lib/addon";
import { normalizeAllowedDays } from "@/lib/allowed-days";
import { normalizeActiveMonths } from "@/lib/seasons";
import { normalizeWinterRule } from "@/lib/winter";
import { scheduleHaMqttSync } from "@/lib/ha-mqtt";
import { prisma } from "@/lib/prisma";
import { notificationTimeFields } from "@/lib/notification-time";
import { dropCleanUnheldAssignments, moveOutOfSeasonAssignments } from "@/lib/scheduler";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();
  const { name, roomId, difficulty, frequencyDays, allowedDays, activeMonths, winterRule, assignableUserIds, lastDoneAt, important, skipLimit, dueOnly, hideFromCleaner, notes, addonName, addonFrequencyDays, addonPoints, addonLastDoneAt, addon2Name, addon2FrequencyDays, addon2Points, addon2LastDoneAt } = body;
  const addon = addonName !== undefined
    ? addonFields({ addonName, addonFrequencyDays, addonPoints, addonLastDoneAt, addon2Name, addon2FrequencyDays, addon2Points, addon2LastDoneAt })
    : null;

  if (skipLimit !== undefined && typeof skipLimit !== "boolean") {
    return NextResponse.json({ error: "skipLimit must be a boolean" }, { status: 400 });
  }

  // Replace assignable users if provided
  if (assignableUserIds !== undefined) {
    await prisma.taskAssignableUser.deleteMany({ where: { taskId: id } });
    if (assignableUserIds.length > 0) {
      await prisma.taskAssignableUser.createMany({
        data: assignableUserIds.map((userId: string) => ({ taskId: id, userId })),
      });
    }
  }

  const task = await prisma.task.update({
    where: { id },
    data: {
      ...(name !== undefined && { name }),
      ...(roomId !== undefined && { roomId: roomId || null }),
      ...(difficulty !== undefined && { difficulty: Number(difficulty) }),
      ...(frequencyDays !== undefined && { frequencyDays: Number(frequencyDays) }),
      ...(allowedDays !== undefined && { allowedDays: normalizeAllowedDays(allowedDays) }),
      ...(activeMonths !== undefined && { activeMonths: normalizeActiveMonths(activeMonths) }),
      ...(winterRule !== undefined && { winterRule: normalizeWinterRule(winterRule) }),
      ...(lastDoneAt !== undefined && { lastDoneAt: lastDoneAt ? new Date(lastDoneAt) : null }),
      ...(important !== undefined && { important: Boolean(important) }),
      ...(skipLimit !== undefined && { skipLimit }),
      ...(dueOnly !== undefined && { dueOnly: Boolean(dueOnly) }),
      ...(hideFromCleaner !== undefined && { hideFromCleaner: Boolean(hideFromCleaner) }),
      ...(notes !== undefined && { notes: typeof notes === "string" ? notes.trim().slice(0, 2000) : "" }),
      ...(addon && addon),
      ...notificationTimeFields(body),
    },
    include: { assignableUsers: { include: { user: true } } },
  });

  await dropCleanUnheldAssignments();
  if (activeMonths !== undefined || winterRule !== undefined) await moveOutOfSeasonAssignments();
  scheduleHaMqttSync();
  return NextResponse.json(task);
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.task.delete({ where: { id } });
  scheduleHaMqttSync();
  return NextResponse.json({ ok: true });
}
