import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CONFIG_DIR = join(import.meta.dirname, "..", "config");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** `config/defaults.json`, overlaid with `config/<NODE_ENV>.json` when that file exists. */
export function loadConfig(env = process.env.NODE_ENV) {
  const config = readJson(join(CONFIG_DIR, "defaults.json"));
  const overlay = env ? join(CONFIG_DIR, `${env}.json`) : null;
  if (overlay !== null && existsSync(overlay)) Object.assign(config, readJson(overlay));
  return Object.freeze(config);
}

export const config = loadConfig();
