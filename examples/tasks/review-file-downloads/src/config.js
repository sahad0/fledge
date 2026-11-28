import { join, resolve } from "node:path";

/** Settings from the environment. Everything the service writes lives under `dataDir`. */
export function loadConfig(env = process.env) {
  const dataDir = resolve(env.NOTES_DATA_DIR ?? "./data");
  return {
    port: Number(env.PORT ?? 3100),
    dataDir,
    uploadsDir: join(dataDir, "uploads"),
  };
}
