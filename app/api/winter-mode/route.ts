import { NextResponse } from "next/server";
import { winterModeStatus } from "@/lib/winter-mode";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await winterModeStatus());
}
