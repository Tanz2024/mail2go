import { PersistenceError, assertRuntimeProviderSelection, type PersistenceProviderId } from "./provider";

export interface RuntimePersistenceConfig {
  provider: PersistenceProviderId;
}

/** PostgreSQL is recommended; SQLite remains the default so existing installations keep working. */
export function readRuntimePersistenceConfig(env: Readonly<Record<string, string | undefined>> = process.env): RuntimePersistenceConfig {
  const requested = env.UNIMAIL_RUNTIME_PROVIDER;
  if (requested && requested !== "sqlite" && requested !== "postgres") {
    throw new PersistenceError("INVALID_CONFIGURATION", "UNIMAIL_RUNTIME_PROVIDER must be sqlite or postgres.");
  }
  if (requested === "postgres") {
    if (!env.POSTGRES_RUNTIME_URL) throw new PersistenceError("INVALID_CONFIGURATION", "POSTGRES_RUNTIME_URL is required for PostgreSQL runtime.");
    return { provider: "postgres" };
  }
  return { provider: assertRuntimeProviderSelection(requested) };
}
