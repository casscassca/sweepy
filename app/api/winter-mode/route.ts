import { NextResponse } from "next/server";
import { setWinterMode, winterModeStatus } from "@/lib/winter-mode";
import { parseWinterModeRequest } from "@/lib/winter-mode-write";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await winterModeStatus());
}

/**
 * Flip the Home Assistant winter mode toggle. Body: { "on": true | false }.
 * Protected like the other API routes (session cookie or household bearer token).
 * The Settings page asks for confirmation before calling this.
 */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Send a JSON body" }, { status: 400 });
  }
  const parsed = parseWinterModeRequest(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const result = await setWinterMode(parsed.on);
  if (!result.ok) {
    return NextResponse.json({ ...result.status, error: result.error }, { status: result.httpStatus });
  }
  return NextResponse.json(result.status);
}
