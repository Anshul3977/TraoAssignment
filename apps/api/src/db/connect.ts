import mongoose from "mongoose";

/** Fail a background connect quickly so a dead Atlas host does not sit for 30s. */
const SERVER_SELECTION_TIMEOUT_MS = 8_000;

let errorLoggerAttached = false;

/**
 * Driver `error` events are otherwise uncaught and kill the process.
 * Safe to call more than once.
 */
export function attachMongoErrorLogger(): void {
  if (errorLoggerAttached) return;
  errorLoggerAttached = true;
  mongoose.connection.on("error", (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `MongoDB connection error: ${message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "mongodb://<redacted>")}`,
    );
  });
}

export function isMongoReady(): boolean {
  return mongoose.connection.readyState === 1;
}

/**
 * Connect once per process. Safe to call again when already connected.
 * Rejects instead of hanging when DNS or the server is unreachable.
 */
export async function connectMongo(uri: string): Promise<typeof mongoose> {
  if (!uri || uri.trim() === "") {
    throw new Error("MONGODB_URI is required");
  }
  attachMongoErrorLogger();
  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }
  return mongoose.connect(uri, {
    serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
  });
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
