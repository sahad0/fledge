// Where the desktop app finds the files the server needs, and where it keeps its own.
import { join, resolve } from "node:path";

export interface AppLocations {
  /** The built web UI. */
  readonly webDist: string;
  /** The practice task library. */
  readonly tasksDir: string;
}

/**
 * The packaged app carries the UI and the practice tasks as plain folders next to app.asar
 * (`resources/web`, `resources/tasks`), so the server can read and copy them like any other
 * folder. Unpackaged (`pnpm desktop:dev`) the app runs from `apps/desktop/dist/app` and uses the
 * repository's own folders.
 */
export function appLocations(options: {
  readonly packaged: boolean;
  /** Electron's `process.resourcesPath`. */
  readonly resourcesPath: string;
  /** Electron's `app.getAppPath()`. */
  readonly appPath: string;
}): AppLocations {
  if (options.packaged) {
    return { webDist: join(options.resourcesPath, "web"), tasksDir: join(options.resourcesPath, "tasks") };
  }
  const repo = resolve(options.appPath, "../../../..");
  return { webDist: join(repo, "apps", "web", "dist"), tasksDir: join(repo, "examples", "tasks") };
}

/**
 * Electron's own profile folder (window size, Chromium caches, the single-instance lock). With
 * FLEDGE_HOME set (development, tests, a second copy) it lives inside that folder, so such a run
 * never touches the normal profile and does not count as the same instance. Otherwise null: the
 * system's usual place for the app (`%APPDATA%\Fledge` on Windows).
 */
export function profileDir(env: NodeJS.ProcessEnv): string | null {
  const home = env.FLEDGE_HOME?.trim();
  return home ? join(resolve(home), "desktop") : null;
}
