import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createAppModule } from "./app";
import { config } from "./config";
import { assertSettings } from "./settings";
import { startMailer } from "./mailer";
import { Store } from "./store";
import { cookieSessionMiddleware } from "./session-cookies";
import { AlertEngine, LogAlertTransport, MemoryAlertTransport, Metrics, type AlertTransport } from "./monitoring";
import { ApiErrorFilter } from "./http";
import { log, requestId } from "./security-log";
import { startWorkers } from "./worker";
import { readRuntimePersistenceConfig } from "./persistence/runtime-config";
import { createPostgresConnection, verifyPostgresSchema } from "./postgres/connection";
import { createPostgresNestModule } from "./postgres/nest-auth";

async function bootstrap() {
  assertSettings();
  const runtime = readRuntimePersistenceConfig();
  if (runtime.provider === "postgres") {
    const db = createPostgresConnection(process.env.POSTGRES_RUNTIME_URL);
    await db.connect();
    await verifyPostgresSchema(db);
    const app = await NestFactory.create<NestExpressApplication>(createPostgresNestModule(db), { logger: config.production ? ["error", "warn"] : undefined });
    // Same proxy trust as the SQLite runtime: behind Nginx, rate limits must see the forwarded client, not 127.0.0.1.
    app.set("trust proxy", process.env.UNIMAIL_TRUST_PROXY ?? "loopback, linklocal, uniquelocal");
    // Same limit as the SQLite runtime: a CSV import can be up to 512 KB of text.
    app.useBodyParser("json", { limit: "1mb" });
    app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
      res.setHeader("Cache-Control", "no-store, private");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Frame-Options", "DENY");
      if (config.cookieSecure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
      next();
    });
    app.use(cookieSessionMiddleware);
    app.enableShutdownHooks();
    const stop = () => void db.close();
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    await app.listen(config.port, config.host);
    console.log(`PostgreSQL API listening on http://${config.host}:${config.port}/api`);
    return;
  }
  const store = new Store();
  const metrics = new Metrics();
  const transport: AlertTransport = config.alertTransport === "memory" ? new MemoryAlertTransport() : new LogAlertTransport();
  const alerts = new AlertEngine(store, metrics, transport);
  const app = await NestFactory.create<NestExpressApplication>(createAppModule(store, metrics, alerts), { logger: config.production ? ["error", "warn"] : undefined });
  // CSV imports can be up to 512 KB of text.
  app.useBodyParser("json", { limit: "1mb" });
  app.enableCors({ origin: config.webOrigins, credentials: false });
  app.enableShutdownHooks();
  // Browsers reach the API through the web app's /api proxy: take the client IP from
  // X-Forwarded-For, but only when the hop is a local/private proxy (not spoofable from outside).
  app.set("trust proxy", process.env.UNIMAIL_TRUST_PROXY ?? "loopback, linklocal, uniquelocal");
  // HttpOnly cookie sessions (+ CSRF check) for the browser; Bearer tokens keep working for API clients.
  app.use(cookieSessionMiddleware);
  app.useGlobalFilters(new ApiErrorFilter(store, metrics));
  // One structured JSON line per request (with a correlation id) for log aggregation / alerting.
  // Never logs bodies, query strings, cookies or tokens.
  app.use((req: { method: string; originalUrl: string; headers: Record<string, unknown> }, res: { statusCode: number; setHeader(k: string, v: string): void; on(e: "finish", f: () => void): void }, next: () => void) => {
    const id = requestId(req.headers["x-request-id"]);
    req.headers["x-request-id"] = id;
    res.setHeader("X-Request-Id", id);
    // Responses carry personal data and live pickup codes: never cache them anywhere.
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Vary", "Authorization");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    if (config.cookieSecure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    const started = performance.now();
    res.on("finish", () => {
      const path = req.originalUrl.split("?")[0];
      const ms = performance.now() - started;
      metrics.observe(req.method, path, res.statusCode, ms);
      if (path === "/api/health") return;
      log(res.statusCode >= 500 ? "error" : "info", "request", { method: req.method, path, status: res.statusCode, ms: Math.round(ms), requestId: id });
    });
    next();
  });
  const stopMailer = startMailer(store);
  const stopWorkers = startWorkers(store, alerts);
  process.once("SIGTERM", () => {
    stopMailer();
    stopWorkers();
    store.close();
  });
  await app.listen(config.port, config.host);
  console.log(`UniMail API listening on http://${config.host}:${config.port}/api`);
}
process.on("unhandledRejection", (e) => console.error(JSON.stringify({ level: "error", msg: "unhandledRejection", error: String(e) })));
process.on("uncaughtException", (e) => {
  console.error(JSON.stringify({ level: "fatal", msg: "uncaughtException", error: e.stack ?? String(e) }));
  process.exit(1);
});
bootstrap().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
