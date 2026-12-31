import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";

/**
 * Synthetic OpenID Connect provider for tests. It issues RS256-signed ID
 * tokens for whichever subject the test chooses, and can be told to misbehave
 * (wrong issuer/audience/nonce, expired, stale auth_time, foreign signing key).
 * It is not a model of any real university's identity provider.
 */

export interface IdpBehaviour {
  subject: string;
  email?: string;
  iss?: string;
  aud?: string | string[];
  azp?: string;
  nonce?: string;
  expOffsetS?: number;
  authTimeOffsetS?: number;
  signWithForeignKey?: boolean;
  discoveryIssuer?: string;
}

export function startSyntheticIdp(port: number, client: { id: string; secret: string }) {
  const issuer = `http://127.0.0.1:${port}`;
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const foreign = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...(keys.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "k1", alg: "RS256", use: "sig" };
  const behaviour: IdpBehaviour = { subject: "synthetic-subject" };
  const codes = new Map<string, { challenge: string; nonce: string; redirect: string }>();
  let n = 0;

  const jwt = (claims: Record<string, unknown>, key: KeyObject) => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const input = `${enc({ alg: "RS256", kid: "k1", typ: "JWT" })}.${enc(claims)}`;
    return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === "/.well-known/openid-configuration") return json(200, { issuer: behaviour.discoveryIssuer ?? issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
      if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
      if (url.pathname === "/authorize") {
        const code = `code-${++n}`;
        codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", nonce: url.searchParams.get("nonce") ?? "", redirect: url.searchParams.get("redirect_uri") ?? "" });
        res.writeHead(302, { location: `${url.searchParams.get("redirect_uri")}?code=${code}&state=${url.searchParams.get("state")}` });
        return res.end();
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(raw);
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const pkceOk = !!entry && createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === entry.challenge;
        if (!entry || form.get("client_secret") !== client.secret || form.get("client_id") !== client.id || !pkceOk || form.get("redirect_uri") !== entry.redirect) return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: behaviour.iss ?? issuer,
          aud: behaviour.aud ?? client.id,
          ...(behaviour.azp ? { azp: behaviour.azp } : {}),
          sub: behaviour.subject,
          email: behaviour.email,
          nonce: behaviour.nonce ?? entry.nonce,
          iat: now,
          exp: now + (behaviour.expOffsetS ?? 300),
          auth_time: now + (behaviour.authTimeOffsetS ?? 0),
        };
        return json(200, { access_token: "synthetic-at", token_type: "Bearer", id_token: jwt(claims, behaviour.signWithForeignKey ? foreign.privateKey : keys.privateKey) });
      }
      json(404, {});
    });
  });

  return {
    issuer,
    behaviour,
    set(next: Partial<IdpBehaviour> & { subject: string }) {
      for (const k of Object.keys(behaviour)) delete (behaviour as unknown as Record<string, unknown>)[k];
      Object.assign(behaviour, next);
    },
    listen: () => new Promise<void>((r) => server.listen(port, "127.0.0.1", r)),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
