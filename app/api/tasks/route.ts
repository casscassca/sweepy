import { NextResponse } from "next/server";
import { addonFields } from "@/lib/addon";
import { normalizeAllowedDays } from "@/lib/allowed-days";
import { normalizeActiveMonths } from "@/lib/seasons";
import { normalizeWinterRule } from "@/lib/winter";
import { scheduleHaMqttSync } from "@/lib/ha-mqtt";
import { prisma } from "@/lib/prisma";
import { notificationTimeFields } from "@/lib/notification-time";

export async function POST(req: Request) {
  const body = await req.json();
  const { name, roomId, difficulty, frequencyDays, allowedDays, activeMonths, winterRule, assignableUserIds, lastDoneAt, important, skipLimit, dueOnly, hideFromCleaner, notes, addonName, addonFrequencyDays, addonPoints, addonLastDoneAt, addon2Name, addon2FrequencyDays, addon2Points, addon2LastDoneAt } = body;
  if (skipLimit !== undefined && typeof skipLimit !== "boolean") {
    return NextResponse.json({ error: "skipLimit must be a boolean" }, { status: 400 });
  }
  const addon = addonFields({ addonName, addonFrequencyDays, addonPoints, addonLastDoneAt, addon2Name, addon2FrequencyDays, addon2Points, addon2LastDoneAt });

  const task = await prisma.task.create({
    data: {
      name,
      roomId: roomId || null,
      difficulty: Number(difficulty),
      frequencyDays: Number(frequencyDays),
      allowedDays: normalizeAllowedDays(allowedDays),
      activeMonths: normalizeActiveMonths(activeMonths),
      winterRule: normalizeWinterRule(winterRule),
      lastDoneAt: lastDoneAt ? new Date(lastDoneAt) : null,
      important: Boolean(important),
      skipLimit: skipLimit ?? false,
      dueOnly: Boolean(dueOnly),
      hideFromCleaner: Boolean(hideFromCleaner),
      notes: typeof notes === "string" ? notes.trim().slice(0, 2000) : "",
      ...addon,
      ...notificationTimeFields(body),
      assignableUsers: assignableUserIds?.length
        ? { create: assignableUserIds.map((userId: string) => ({ userId })) }
        : undefined,
    },
    include: { assignableUsers: { include: { user: true } } },
  });

  scheduleHaMqttSync();
  return NextResponse.json(task, { status: 201 });
}
