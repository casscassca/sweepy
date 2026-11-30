import { timingSafeEqual } from "crypto";

export const SWEEPY_API_TOKEN_ENV = "SWEEPY_API_TOKEN";

/** Read at call time. Next does not inline `process.env[name]`, so Docker can set this after the image is built. */
export function readApiToken(): string {
  return (process.env[SWEEPY_API_TOKEN_ENV] ?? "").trim().replace(/^['"]+|['"]+$/g, "");
}

/** True when this request presented a Bearer scheme (including an empty token). */
export function hasBearerScheme(header: string | null | undefined): boolean {
  return /^\s*Bearer(?:\s|$)/i.test(header ?? "");
}

export function bearerTokenFromAuthorization(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = header.match(/^\s*Bearer\s+(.*)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token || null;
}

export function isValidApiToken(provided: string | undefined | null): boolean {
  const expected = readApiToken();
  if (!expected || provided == null || provided === "") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Validate a request's Authorization header for Bearer API auth.
 * - "valid" if the Bearer token matches SWEEPY_API_TOKEN
 * - "invalid" if a Bearer scheme was presented but the token is wrong/empty, or the env var is unset
 * - "absent" if no Bearer scheme was presented
 */
export function bearerAuthStatus(header: string | null | undefined): "valid" | "invalid" | "absent" {
  if (!hasBearerScheme(header)) return "absent";
  const token = bearerTokenFromAuthorization(header);
  if (!readApiToken() || !isValidApiToken(token)) return "invalid";
  return "valid";
}
