import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  SWEEPY_API_TOKEN_ENV,
  bearerAuthStatus,
  bearerTokenFromAuthorization,
  hasBearerScheme,
  isValidApiToken,
  readApiToken,
} from "./api-auth";

describe("api bearer auth", () => {
  const previous = process.env[SWEEPY_API_TOKEN_ENV];

  afterEach(() => {
    if (previous === undefined) delete process.env[SWEEPY_API_TOKEN_ENV];
    else process.env[SWEEPY_API_TOKEN_ENV] = previous;
  });

  function setToken(value: string | undefined) {
    if (value === undefined) delete process.env[SWEEPY_API_TOKEN_ENV];
    else process.env[SWEEPY_API_TOKEN_ENV] = value;
  }

  it("reads SWEEPY_API_TOKEN at call time and strips wrapping quotes", () => {
    setToken(undefined);
    assert.equal(readApiToken(), "");
    setToken('  "secret-token"  ');
    assert.equal(readApiToken(), "secret-token");
  });

  it("accepts a matching Bearer token", () => {
    setToken("household-secret");
    assert.equal(isValidApiToken("household-secret"), true);
    assert.equal(bearerAuthStatus("Bearer household-secret"), "valid");
    assert.equal(bearerAuthStatus("bearer household-secret"), "valid");
  });

  it("rejects a wrong or empty Bearer token", () => {
    setToken("household-secret");
    assert.equal(isValidApiToken("nope"), false);
    assert.equal(isValidApiToken(""), false);
    assert.equal(isValidApiToken(null), false);
    assert.equal(bearerAuthStatus("Bearer nope"), "invalid");
    assert.equal(bearerAuthStatus("Bearer"), "invalid");
    assert.equal(bearerAuthStatus("Bearer "), "invalid");
  });

  it("rejects every Bearer attempt when SWEEPY_API_TOKEN is unset", () => {
    setToken(undefined);
    assert.equal(isValidApiToken("household-secret"), false);
    assert.equal(bearerAuthStatus("Bearer household-secret"), "invalid");
    assert.equal(bearerAuthStatus("Bearer"), "invalid");
  });

  it("treats a missing Authorization header as absent, not invalid", () => {
    setToken("household-secret");
    assert.equal(hasBearerScheme(null), false);
    assert.equal(hasBearerScheme("Basic abc"), false);
    assert.equal(bearerAuthStatus(null), "absent");
    assert.equal(bearerAuthStatus("Basic abc"), "absent");
  });

  it("does not throw when the candidate token is a different length", () => {
    setToken("short");
    assert.equal(isValidApiToken("a-much-longer-token"), false);
    assert.equal(bearerAuthStatus("Bearer a-much-longer-token"), "invalid");
  });

  it("parses the token out of the Authorization header", () => {
    assert.equal(bearerTokenFromAuthorization("Bearer abc def"), "abc def");
    assert.equal(bearerTokenFromAuthorization("Bearer"), null);
    assert.equal(bearerTokenFromAuthorization(null), null);
  });
});
