import type { Config } from "./config.ts";
import { ownDataDirectory } from "./data-dir.ts";
import { openDatabases, type Db, type SyncClient } from "./db.ts";
import { guardEnvironment, migrate, queueMigrations, waypointMigrations } from "./migrations.ts";

/** The data directory, held by this process, with both databases open and migrated. */
export interface WriterStore {
  readonly waypoint: Db;
  readonly queue: Db;
  readonly syncClient: SyncClient;
  /** Gives the data directory up. The databases stay open: close them first. Idempotent. */
  readonly release: () => Promise<void>;
}

/** Takes the data directory, then opens, checks and migrates its databases. */
export async function openStore(config: Config): Promise<WriterStore> {
  const release = await ownDataDirectory(config.dataDir);
  const opened: Db[] = [];
  try {
    const { waypoint, queue, syncClient } = await openDatabases(config);
    opened.push(waypoint, queue);
    await guardEnvironment(waypoint, syncClient, config.environment, config.sync);
    await migrate(waypoint, waypointMigrations);
    await migrate(queue, queueMigrations);
    return { waypoint, queue, syncClient, release };
  } catch (error) {
    await Promise.allSettled(opened.map((db) => db.close()));
    await release();
    throw error;
  }
}
