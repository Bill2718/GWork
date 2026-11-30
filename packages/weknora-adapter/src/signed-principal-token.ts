import { createHmac } from "node:crypto";

const maximumLifetimeSeconds = 15 * 60;
const maximumExternalUserIdBytes = 128;

export interface SignedPrincipalTokenInput {
  externalUserId: string;
  tenantId: number;
  expiresAtUnixSeconds: number;
}

export interface SignedPrincipalToken {
  token: string;
  expiresAt: number;
}

/** Issues the WeKnora v0.9.1 API Principal `signed_token` JWT for one user. */
export class WeKnoraSignedPrincipalTokenIssuer {
  readonly #secret: Uint8Array;
  readonly #now: () => number;

  constructor(options: { secret: string | Uint8Array; now?: () => number }) {
    const secret = typeof options.secret === "string"
      ? new TextEncoder().encode(options.secret)
      : new Uint8Array(options.secret);
    if (secret.byteLength < 32 || new Set(secret).size < 8) {
      throw new Error("WeKnora HMAC secret is too weak");
    }
    this.#secret = secret;
    this.#now = options.now ?? Date.now;
  }

  issue(input: SignedPrincipalTokenInput): SignedPrincipalToken {
    if (typeof input.externalUserId !== "string" || input.externalUserId.trim().length === 0 ||
        input.externalUserId !== input.externalUserId.trim() ||
        !input.externalUserId.isWellFormed() ||
        Buffer.byteLength(input.externalUserId, "utf8") > maximumExternalUserIdBytes ||
        hasControlCharacter(input.externalUserId) ||
        !Number.isSafeInteger(input.tenantId) || input.tenantId <= 0 ||
        !Number.isSafeInteger(input.expiresAtUnixSeconds)) {
      throw new Error("Invalid WeKnora signed principal token claims");
    }

    const nowSeconds = Math.floor(this.#now() / 1_000);
    if (!Number.isSafeInteger(nowSeconds)) {
      throw new Error("Invalid clock time for WeKnora signed principal token");
    }
    if (input.expiresAtUnixSeconds <= nowSeconds ||
        input.expiresAtUnixSeconds - nowSeconds > maximumLifetimeSeconds) {
      throw new Error("WeKnora signed principal token expiry is outside the allowed window");
    }

    const header = encode({ alg: "HS256", typ: "JWT" });
    const payload = encode({
      sub: input.externalUserId,
      tenant_id: input.tenantId,
      aud: "weknora",
      iat: nowSeconds,
      exp: input.expiresAtUnixSeconds,
    });
    const signingInput = `${header}.${payload}`;
    const signature = createHmac("sha256", this.#secret).update(signingInput).digest("base64url");
    return { token: `${signingInput}.${signature}`, expiresAt: input.expiresAtUnixSeconds * 1_000 };
  }
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 31 || code === 127;
  });
}
