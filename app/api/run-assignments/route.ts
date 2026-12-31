import { NextResponse } from "next/server";
import { prepareAssignments, reshuffleFrom, runDailyAssignment } from "@/lib/scheduler";
import { format } from "date-fns";

// Manual Re-assign wipes auto rows and rebuilds from current task settings
// (frequency, due-only, important, who can do it). Pins and one-offs stay.
// Unlike midnight, it also forgets unpinned chores you had dragged onto a day.
export async function POST(req: Request) {
  const { searchParams } = new URL(req.url);
  const date = searchParams.get("date") ?? format(new Date(), "yyyy-MM-dd");
  const isManual = searchParams.get("manual") !== "false";

  // keepHeld=true repicks the whole planning window like the midnight run,
  // without forgetting chores someone moved onto a day by hand.
  if (searchParams.get("keepHeld") === "true") {
    return NextResponse.json(await reshuffleFrom(date, 21, { keepHeld: true }));
  }
  if (isManual) return NextResponse.json(await reshuffleFrom(date));

  await prepareAssignments(date);
  const result = await runDailyAssignment(date, date, { prepare: false });
  return NextResponse.json(result);
}
