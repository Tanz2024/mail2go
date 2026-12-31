// @vitest-environment node
import { parseCookies } from "../../backend/src/session-cookies";

describe("reading cookies", () => {
  it("reads names and encoded values", () => {
    const c = parseCookies("a=1; unimail_session=abc%20d; b=x=y");
    expect([c.a, c.unimail_session, c.b]).toEqual(["1", "abc d", "x=y"]);
    expect(Object.keys(parseCookies(undefined))).toEqual([]);
  });

  it("skips a value that isn't valid encoding and keeps the others", () => {
    const c = parseCookies("broken=%E0%A4%A; unimail_session=ok");
    expect(c.broken).toBeUndefined();
    expect(c.unimail_session).toBe("ok");
  });

  it("gives a client no way to a prototype", () => {
    const c = parseCookies("__proto__=x; constructor=y");
    expect(Object.getPrototypeOf(c)).toBeNull();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    expect(parseCookies("a=1").constructor).toBeUndefined();
  });
});
