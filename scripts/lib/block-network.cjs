/**
 * Test-only network block. Loaded into every Node process a test run starts (NODE_OPTIONS=--require),
 * it refuses any connection or name lookup that would leave this machine, so a test can never reach a
 * live site, an identity provider or a real mailbox — even if a URL is misconfigured.
 * Allowed: loopback addresses and Unix sockets.
 */
const net = require("node:net");
const dns = require("node:dns");

if (!globalThis.__networkBlocked) {
  globalThis.__networkBlocked = true;
  const local = (host) => {
    const h = String(host ?? "localhost").toLowerCase().replace(/^\[|\]$/g, "");
    return h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0" || h === "::" || /^(::ffff:)?127\.\d+\.\d+\.\d+$/.test(h);
  };
  const refusal = (host) => Object.assign(new Error(`Network blocked during tests: ${host}`), { code: "ENETBLOCKED", host });

  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    // net.connect() passes one already-normalised [options, callback] array.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = typeof first === "object" && first !== null ? first : /^\d+$/.test(String(first)) ? { host: typeof args[1] === "string" ? args[1] : undefined } : { path: first };
    if (!options.path && !local(options.host)) {
      process.nextTick(() => this.destroy(refusal(options.host)));
      return this;
    }
    return connect.apply(this, args);
  };

  const lookup = dns.lookup;
  dns.lookup = function (host, options, callback) {
    const done = typeof options === "function" ? options : callback;
    if (!local(host) && !net.isIP(String(host))) return void process.nextTick(() => done(refusal(host)));
    return lookup.apply(this, arguments);
  };
  const lookupPromise = dns.promises.lookup;
  dns.promises.lookup = async function (host, ...rest) {
    if (!local(host) && !net.isIP(String(host))) throw refusal(host);
    return lookupPromise.call(this, host, ...rest);
  };
}
