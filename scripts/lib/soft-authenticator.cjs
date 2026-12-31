// Software WebAuthn authenticator for tests (ES256, "none" attestation, discoverable credentials).
// It only produces standard client data / authenticator data / signatures; all verification is done
// by the server under test. Knobs let a test misbehave on purpose (origin, rpId, UV, counter).
const crypto = require("node:crypto");

const b64u = (b) => Buffer.from(b).toString("base64url");
const sha = (b) => crypto.createHash("sha256").update(b).digest();

// Minimal CBOR encoder: unsigned/negative ints, byte strings, text strings, maps.
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}
function cbor(v) {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === "string") { const s = Buffer.from(v, "utf8"); return Buffer.concat([head(3, s.length), s]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("unsupported cbor value");
}

class SoftAuthenticator {
  constructor(origin) { this.origin = origin; this.creds = new Map(); }

  /** navigator.credentials.create() equivalent. Returns a RegistrationResponseJSON. */
  create(options, knobs = {}) {
    const rpId = knobs.rpId ?? options.rp.id;
    const keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = keys.publicKey.export({ format: "jwk" });
    const credId = knobs.credentialId ? Buffer.from(knobs.credentialId, "base64url") : crypto.randomBytes(16);
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
    const flags = 0x01 | (knobs.uv === false ? 0 : 0x04) | 0x40;
    const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
    const authData = Buffer.concat([sha(rpId), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), len, credId, cose]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: knobs.origin ?? this.origin, crossOrigin: false }));
    const id = b64u(credId);
    if (!knobs.credentialId) this.creds.set(id, { privateKey: keys.privateKey, counter: 0, userHandle: options.user.id });
    return { id, rawId: id, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))), transports: ["internal"] } };
  }

  /** navigator.credentials.get() equivalent. Returns an AuthenticationResponseJSON. */
  get(options, credentialId, knobs = {}) {
    const cred = this.creds.get(credentialId);
    if (!cred) throw new Error("no such credential on this authenticator");
    cred.counter = knobs.counter ?? cred.counter + 1;
    const flags = 0x01 | (knobs.uv === false ? 0 : 0x04);
    const counter = Buffer.alloc(4); counter.writeUInt32BE(cred.counter);
    const authData = Buffer.concat([sha(knobs.rpId ?? options.rpId), Buffer.from([flags]), counter]);
    const clientData = Buffer.from(JSON.stringify({ type: knobs.type ?? "webauthn.get", challenge: knobs.challenge ?? options.challenge, origin: knobs.origin ?? this.origin, crossOrigin: false }));
    const signature = crypto.sign("sha256", Buffer.concat([authData, sha(clientData)]), cred.privateKey);
    return { id: credentialId, rawId: credentialId, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: cred.userHandle } };
  }
}

module.exports = { SoftAuthenticator };
