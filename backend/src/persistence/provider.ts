export type PersistenceProviderId = "sqlite" | "postgres";

export type PersistenceErrorCode =
  | "NOT_INITIALIZED"
  | "ALREADY_CLOSED"
  | "INVALID_CONFIGURATION"
  | "CONNECTION_FAILED"
  | "TRANSACTION_FAILED"
  | "DETACHED_TRANSACTION";

export class PersistenceError extends Error {
  constructor(public readonly code: PersistenceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PersistenceError";
  }
}

export interface TransactionContext {
  readonly provider: PersistenceProviderId;
}

export interface PersistenceProvider<TTransaction extends TransactionContext = TransactionContext> {
  readonly id: PersistenceProviderId;
  initialize(): Promise<void>;
  transaction<T>(work: (context: TTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Runtime selection is intentionally disabled until a separately approved cutover. */
export function assertRuntimeProviderSelection(provider: string | undefined): "sqlite" {
  if (provider && provider !== "sqlite") {
    throw new PersistenceError("INVALID_CONFIGURATION", "PostgreSQL runtime selection is not authorized in this phase.");
  }
  return "sqlite";
}
