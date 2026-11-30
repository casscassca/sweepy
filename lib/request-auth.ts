import { cookies } from "next/headers";
import { bearerAuthStatus } from "@/lib/api-auth";
import { COOKIE_NAME, verifySessionToken } from "@/lib/auth";

export type RequestAuth =
  | { kind: "bearer" }
  | { kind: "session"; userId: string };

/** Cookie session, or a valid household API token (service/admin context). */
export async function getRequestAuth(req: Request): Promise<RequestAuth | null> {
  const status = bearerAuthStatus(req.headers.get("authorization"));
  if (status === "valid") return { kind: "bearer" };
  if (status === "invalid") return null;
  const jar = await cookies();
  const userId = await verifySessionToken(jar.get(COOKIE_NAME)?.value);
  return userId ? { kind: "session", userId } : null;
}
