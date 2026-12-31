import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** The test runs themselves must be unable to reach the internet. 192.0.2.1 is a reserved documentation address. */
describe("test network isolation", () => {
  const attempt = (code: string) => execFileSync(process.execPath, ["-e", code], { encoding: "utf8" }).trim();

  it("blocks host names, IP addresses and TLS in processes started by tests", () => {
    expect(attempt(`fetch("https://example.com").catch(e=>console.log(e.cause.code))`)).toBe("ENETBLOCKED");
    expect(attempt(`fetch("http://192.0.2.1").catch(e=>console.log(e.cause.code))`)).toBe("ENETBLOCKED");
    expect(attempt(`require("tls").connect(443,"example.com").on("error",e=>console.log(e.code))`)).toBe("ENETBLOCKED");
    expect(attempt(`require("net").connect({port:25,host:"192.0.2.1"}).on("error",e=>console.log(e.code))`)).toBe("ENETBLOCKED");
    expect(attempt(`require("dns").promises.lookup("example.com").catch(e=>console.log(e.code))`)).toBe("ENETBLOCKED");
  });

  it("still allows local servers", async () => {
    const server = createServer((_q, r) => r.end("ok")).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const { port } = server.address() as AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe("ok");
    expect(await (await fetch(`http://localhost:${port}`)).text()).toBe("ok");
    server.close();
  });
});
