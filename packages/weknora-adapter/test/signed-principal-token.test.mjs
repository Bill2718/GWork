import assert from "node:assert/strict";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { test } from "node:test";
import { WeKnoraSignedPrincipalTokenIssuer } from "../dist/proxy.js";

const now = Date.UTC(2026, 11, 1, 4, 0, 0);
const nowSeconds = now / 1_000;

test("issues HS256 WeKnora principal JWT with exact audience, tenant and short expiry", () => {
  const secret = randomBytes(32);
  const issuer = new WeKnoraSignedPrincipalTokenIssuer({ secret, now: () => now });
  const issued = issuer.issue({
    externalUserId: "gwork-synthetic-user-a",
    tenantId: 123,
    expiresAtUnixSeconds: nowSeconds + 900,
  });
  const [encodedHeader, encodedPayload, encodedSignature] = issued.token.split(".");
  const header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  const expectedSignature = createHmac("sha256", secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();
  const actualSignature = Buffer.from(encodedSignature, "base64url");

  assert.deepEqual(header, { alg: "HS256", typ: "JWT" });
  assert.deepEqual(payload, {
    sub: "gwork-synthetic-user-a",
    tenant_id: 123,
    aud: "weknora",
    iat: nowSeconds,
    exp: nowSeconds + 900,
  });
  assert.equal(actualSignature.length, expectedSignature.length);
  assert.ok(timingSafeEqual(actualSignature, expectedSignature));
  assert.equal(issued.expiresAt, (nowSeconds + 900) * 1_000);
  assert.ok(!issued.token.includes(secret.toString("utf8")));
});

test("rejects weak HMAC secrets without exposing them", () => {
  assert.throws(() => new WeKnoraSignedPrincipalTokenIssuer({ secret: "too-short" }), /too weak/);
  assert.throws(() => new WeKnoraSignedPrincipalTokenIssuer({ secret: Buffer.alloc(32, 0x61) }), /too weak/);
});

test("rejects invalid subjects, tenant IDs and expired or overlong expiries", () => {
  const issuer = new WeKnoraSignedPrincipalTokenIssuer({ secret: randomBytes(32), now: () => now });
  const valid = {
    externalUserId: "synthetic-user",
    tenantId: 1,
    expiresAtUnixSeconds: nowSeconds + 60,
  };
  for (const input of [
    { ...valid, externalUserId: "" },
    { ...valid, externalUserId: "   " },
    { ...valid, externalUserId: " user" },
    { ...valid, externalUserId: "user " },
    { ...valid, externalUserId: "bad\nsubject" },
    { ...valid, externalUserId: "x".repeat(129) },
    { ...valid, externalUserId: "é".repeat(65) },
    { ...valid, externalUserId: `bad${String.fromCharCode(0xd800)}` },
    { ...valid, tenantId: 0 },
    { ...valid, tenantId: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, expiresAtUnixSeconds: nowSeconds },
    { ...valid, expiresAtUnixSeconds: nowSeconds + 901 },
  ]) {
    assert.throws(() => issuer.issue(input));
  }
  const boundary = issuer.issue({ ...valid, expiresAtUnixSeconds: nowSeconds + 900 });
  assert.equal(boundary.expiresAt, (nowSeconds + 900) * 1_000);
  assert.ok(issuer.issue({ ...valid, externalUserId: "x".repeat(128) }).token);
});

test("rejects invalid clock values before issuing a token", () => {
  const valid = {
    externalUserId: "synthetic-user",
    tenantId: 1,
    expiresAtUnixSeconds: nowSeconds + 60,
  };
  for (const clockValue of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_VALUE]) {
    const issuer = new WeKnoraSignedPrincipalTokenIssuer({
      secret: randomBytes(32),
      now: () => clockValue,
    });
    assert.throws(() => issuer.issue(valid), /Invalid clock time/);
  }
});
