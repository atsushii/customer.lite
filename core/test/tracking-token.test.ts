// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  signClickToken,
  signOpenToken,
  trackingKeyRing,
  trackingKeysFromConfig,
  verifyClickToken,
  verifyOpenToken,
} from "../src/index";

// Click and open tokens (ADR 0020, ADR 0046): `base64url(payload).signature`,
// self-contained and signed, so the tracker redirects without storage and only
// to a URL this installation signed.

// Obviously fake keys: test values, never a real secret.
const OLD = { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" };
const NEW = { kid: "k2", secret: "test-only-fake-signing-key-two-0000000000" };
const keys = trackingKeyRing([NEW, OLD]);
const click = {
  projectId: "prj_1",
  messageId: "msg_abc",
  linkIndex: 3,
  url: "https://shop.example.test/pricing?plan=pro&utm=a#top",
};
const open = { projectId: "prj_1", messageId: "msg_abc" };

type Payload = Record<string, unknown>;

function decodePayload(token: string): Payload {
  return JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as Payload;
}

function encodePayload(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

/**
 * A token over `payload` with a correct signature under `secret`, bypassing the
 * signing functions' checks. Signed with WebCrypto, not the library the code
 * under test uses, so the two implementations check each other.
 */
async function signRaw(payload: unknown, secret = NEW.secret): Promise<string> {
  const encoded = encodePayload(payload);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return `${encoded}.${Buffer.from(signature).toString("base64url")}`;
}

/** `token` with its payload changed and its signature kept. */
function withPayload(token: string, change: (payload: Payload) => void): string {
  const payload = decodePayload(token);
  change(payload);
  return `${encodePayload(payload)}.${token.split(".")[1]!}`;
}

describe("tracking tokens", () => {
  it("round-trips a click token to exactly what was signed", () => {
    expect(verifyClickToken(keys, signClickToken(keys, click))).toEqual(click);
  });

  it("round-trips an open token", () => {
    expect(verifyOpenToken(keys, signOpenToken(keys, open))).toEqual(open);
  });

  it("is safe in a URL path", () => {
    expect(signClickToken(keys, click)).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  });

  it("signs as HMAC-SHA256 over the encoded payload, so any implementation of ADR 0020 verifies it", async () => {
    const token = signClickToken(keys, click);
    expect(token).toBe(await signRaw(decodePayload(token)));
  });

  it("holds the key ID, the type, the project, the message, the link index, and the URL only", () => {
    const token = signClickToken(keys, click);
    expect(decodePayload(token)).toEqual({
      kid: "k2",
      t: "c",
      project_id: "prj_1",
      message_id: "msg_abc",
      link_index: 3,
      url: click.url,
    });
    expect(decodePayload(signOpenToken(keys, open))).toEqual({
      kid: "k2",
      t: "o",
      project_id: "prj_1",
      message_id: "msg_abc",
    });
  });

  it("holds no signing secret, in the token or in its decoded payload", () => {
    const token = signClickToken(keys, click);
    for (const { secret } of [OLD, NEW]) {
      expect(token).not.toContain(secret);
      expect(JSON.stringify(decodePayload(token))).not.toContain(secret);
    }
  });

  it("refuses to sign a message or project ID that is not a generated ID", () => {
    for (const odd of [
      { ...click, messageId: "msg_é" },
      { ...click, projectId: "prj é" },
      { ...click, projectId: "prj/1" },
      { ...click, messageId: "" },
    ]) {
      expect(() => signClickToken(keys, odd)).toThrow();
    }
    expect(() => signOpenToken(keys, { ...open, projectId: 'prj"1' })).toThrow();
  });

  describe("forgery and tampering", () => {
    it("refuses a token signed with a key that is not in the ring", async () => {
      const forged = await signRaw(
        { ...decodePayload(signClickToken(keys, click)), url: "https://evil.example.test/" },
        "attacker-guess-fake-key-000000000000000000",
      );
      expect(verifyClickToken(keys, forged)).toBeNull();
    });

    it.each<[string, (p: Payload) => void]>([
      ["the URL", (p) => (p.url = "https://evil.example.test/")],
      ["the project", (p) => (p.project_id = "prj_2")],
      ["the message", (p) => (p.message_id = "msg_other")],
      ["the link index", (p) => (p.link_index = 4)],
      ["the type", (p) => (p.t = "o")],
      ["the key ID", (p) => (p.kid = "k1")],
    ])("refuses a token whose payload was changed: %s", (_what, change) => {
      const tampered = withPayload(signClickToken(keys, click), change);
      expect(verifyClickToken(keys, tampered)).toBeNull();
      expect(verifyOpenToken(keys, tampered)).toBeNull();
    });

    it("refuses a changed, truncated, lengthened, or missing signature", () => {
      const token = signClickToken(keys, click);
      const [payload, signature] = token.split(".") as [string, string];
      const flipped = signature.startsWith("A")
        ? `B${signature.slice(1)}`
        : `A${signature.slice(1)}`;
      for (const bad of [
        `${payload}.${flipped}`,
        token.slice(0, -1),
        `${token}A`,
        payload,
        `${payload}.`,
        `${payload}.${signature}.${signature}`,
        `${payload}.${signature}=`,
      ]) {
        expect(verifyClickToken(keys, bad)).toBeNull();
      }
    });

    it("refuses another spelling of the same signature bits, so one click has one token", () => {
      // 43 base64url characters hold 258 bits; the last character's low 2 bits are unused.
      const token = signClickToken(keys, click);
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const last = alphabet.indexOf(token.at(-1)!);
      const alias = token.slice(0, -1) + alphabet[last ^ 1]!;
      expect(verifyClickToken(keys, alias)).toBeNull();
    });

    it.each([
      "",
      ".",
      "a.b",
      "not a token",
      "../../etc/passwd",
      `${"A".repeat(5000)}.${"A".repeat(43)}`,
      `${encodePayload(null)}.${"A".repeat(43)}`,
      `${encodePayload([])}.${"A".repeat(43)}`,
      `${Buffer.from("{").toString("base64url")}.${"A".repeat(43)}`,
      `${encodePayload({ kid: "__proto__" })}.${"A".repeat(43)}`,
      `${encodePayload({ kid: "toString" })}.${"A".repeat(43)}`,
      `${encodePayload({ kid: 2 })}.${"A".repeat(43)}`,
    ])("refuses malformed input %j without throwing", (input) => {
      expect(verifyClickToken(keys, input)).toBeNull();
      expect(verifyOpenToken(keys, input)).toBeNull();
    });
  });

  describe("token types", () => {
    it("refuses an open token as a click token, and the reverse", () => {
      expect(verifyClickToken(keys, signOpenToken(keys, open))).toBeNull();
      expect(verifyOpenToken(keys, signClickToken(keys, click))).toBeNull();
    });

    it("refuses a correctly signed token whose fields fit the route but whose type is the other one", async () => {
      const clickShaped = decodePayload(signClickToken(keys, click));
      const openShaped = decodePayload(signOpenToken(keys, open));
      expect(verifyClickToken(keys, await signRaw({ ...clickShaped, t: "o" }))).toBeNull();
      expect(verifyOpenToken(keys, await signRaw({ ...openShaped, t: "c" }))).toBeNull();
    });

    it("refuses a correctly signed token without a type or with an unknown one", async () => {
      const { t: _type, ...untyped } = decodePayload(signClickToken(keys, click));
      expect(verifyClickToken(keys, await signRaw(untyped))).toBeNull();
      expect(verifyClickToken(keys, await signRaw({ ...untyped, t: "x" }))).toBeNull();
    });
  });

  describe("key rotation", () => {
    it("signs with the first key and verifies with every key in the ring", () => {
      const sentBeforeRotation = signClickToken(trackingKeyRing([OLD]), click);
      expect(decodePayload(sentBeforeRotation).kid).toBe("k1");
      expect(decodePayload(signClickToken(keys, click)).kid).toBe("k2");
      expect(verifyClickToken(keys, sentBeforeRotation)).toEqual(click);
    });

    it("refuses a token of a retired key, one removed from the ring", () => {
      const sentWithOld = signClickToken(trackingKeyRing([OLD]), click);
      expect(verifyClickToken(trackingKeyRing([NEW]), sentWithOld)).toBeNull();
    });

    it("refuses a token naming an unknown key ID, even when signed with the signing key's secret", () => {
      for (const secret of [OLD.secret, NEW.secret]) {
        const other = trackingKeyRing([{ kid: "k9", secret }]);
        expect(verifyClickToken(keys, signClickToken(other, click))).toBeNull();
      }
    });

    it("refuses a signature of one key presented under another key's ID", () => {
      const signedByOld = signClickToken(trackingKeyRing([OLD]), click);
      const relabelled = trackingKeyRing([{ kid: "k1", secret: NEW.secret }]);
      expect(verifyClickToken(relabelled, signedByOld)).toBeNull();
    });
  });

  describe("TRACKING_SIGNING_KEYS", () => {
    it("reads a JSON list of key IDs and secrets, in order: the first signs", () => {
      const ring = trackingKeysFromConfig(JSON.stringify([NEW, OLD]));
      expect(ring.signing.kid).toBe("k2");
      expect([...ring.byKid.keys()]).toEqual(["k2", "k1"]);
      expect(verifyClickToken(ring, signClickToken(keys, click))).toEqual(click);
    });

    it.each([
      ["not JSON", "k1:secret"],
      ["not a list", JSON.stringify(NEW)],
      ["an empty list", "[]"],
      ["a key without a secret", JSON.stringify([{ kid: "k1" }])],
      ["a key with another field", JSON.stringify([{ ...NEW, note: "x" }])],
      ["a secret that is not a string", JSON.stringify([{ kid: "k1", secret: 12 }])],
      ["a short secret", JSON.stringify([{ kid: "k1", secret: "short-fake" }])],
    ])("refuses %s, and never puts the value in its error", (_case, value) => {
      let message = "";
      try {
        trackingKeysFromConfig(value);
      } catch (error) {
        message = String(error);
      }
      expect(message).toMatch(/^TrackingSettingError: TRACKING_SIGNING_KEYS /);
      expect(message).not.toContain(value);
      for (const secret of [NEW.secret, OLD.secret, "short-fake"]) {
        expect(message).not.toContain(secret);
      }
    });
  });

  describe("the key ring", () => {
    it("refuses no keys, a short secret, a malformed key ID, and a repeated key ID", () => {
      expect(() => trackingKeyRing([])).toThrow();
      expect(() => trackingKeyRing([{ kid: "k1", secret: "short" }])).toThrow();
      expect(() => trackingKeyRing([{ kid: "k 1", secret: OLD.secret }])).toThrow();
      expect(() => trackingKeyRing([OLD, { kid: "k1", secret: NEW.secret }])).toThrow();
    });

    it("takes any well-formed key ID, `__proto__` included, as a plain name", () => {
      const odd = trackingKeyRing([{ kid: "__proto__", secret: OLD.secret }]);
      expect(verifyClickToken(odd, signClickToken(odd, click))).toEqual(click);
    });

    it("never puts a secret in its error", () => {
      for (const bad of [
        [OLD, { kid: "k1", secret: NEW.secret }],
        [{ kid: "k 1", secret: NEW.secret }],
        [{ kid: "k1", secret: "short-fake" }],
      ]) {
        let message = "";
        try {
          trackingKeyRing(bad);
        } catch (error) {
          message = String(error);
        }
        expect(message).not.toBe("");
        for (const { secret } of bad) expect(message).not.toContain(secret);
      }
    });
  });

  describe("the redirect target", () => {
    const refused = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "ftp://files.example.test/a",
      "mailto:someone@example.test",
      "//evil.example.test/",
      "/relative",
      "relative",
      "http:evil.example.test",
      "https:/evil.example.test",
      "https:\\\\evil.example.test",
      "https://shop.example.test\\@evil.example.test/",
      "https://user:pass@shop.example.test/",
      "https://user@shop.example.test/",
      "https://@shop.example.test/",
      "https://:@shop.example.test/",
      " https://shop.example.test/",
      "https://shop.example.test/\n",
      "https://shop.exa\tmple.test/",
      "https://",
      'https://shop.example.test"x/',
      "https://shop.example.test'x/",
      "",
      `https://shop.example.test/${"a".repeat(2000)}`,
    ];

    it.each(refused)("cannot sign %j", (url) => {
      expect(() => signClickToken(keys, { ...click, url })).toThrow();
    });

    it.each(refused)(
      "refuses a correctly signed token whose URL is %j, so a signing bug cannot become a redirect",
      async (url) => {
        const payload = { ...decodePayload(signClickToken(keys, click)), url };
        expect(verifyClickToken(keys, await signRaw(payload))).toBeNull();
      },
    );

    it("returns only the URL that was signed, as an http(s) URL", () => {
      for (const url of [
        "http://shop.example.test/",
        "https://shop.example.test/a%20b?q=%E3%81%82&x=1#frag",
        "https://xn--r8jz45g.example.test/",
        "https://shop.example.test:8443/path",
      ]) {
        const verified = verifyClickToken(keys, signClickToken(keys, { ...click, url }));
        expect(verified?.url).toBe(url);
        expect(verified?.url).toMatch(/^https?:\/\//);
      }
    });

    it("refuses a URL that is not in the form the URL parser writes, so one destination has one spelling", () => {
      for (const url of [
        "HTTPS://Shop.Example.test/",
        "https://shop.example.test",
        "https://shop.example.test/é",
      ]) {
        expect(() => signClickToken(keys, { ...click, url })).toThrow();
      }
    });

    it("refuses a correctly signed payload with extra, missing, or wrongly typed fields", async () => {
      const base = decodePayload(signClickToken(keys, click));
      for (const payload of [
        { ...base, customer_id: "cus_1" },
        { ...base, email: "a@example.test" },
        { ...base, link_index: "3" },
        { ...base, link_index: -1 },
        { ...base, link_index: 1.5 },
        { ...base, link_index: 1e9 },
        { ...base, project_id: "" },
        { ...base, project_id: "prj/../x" },
        { ...base, message_id: 7 },
        { kid: "k2", t: "c", project_id: "prj_1", message_id: "msg_abc" },
      ]) {
        expect(verifyClickToken(keys, await signRaw(payload))).toBeNull();
      }
      const openBase = decodePayload(signOpenToken(keys, open));
      expect(verifyOpenToken(keys, await signRaw(openBase))).toEqual(open);
      expect(verifyOpenToken(keys, await signRaw({ ...openBase, url: click.url }))).toBeNull();
      expect(verifyOpenToken(keys, await signRaw({ ...openBase, link_index: 0 }))).toBeNull();
    });
  });
});
