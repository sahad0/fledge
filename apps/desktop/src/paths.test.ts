import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { unpackedPath } from "../../server/src/terminals.ts";

import { appLocations, profileDir } from "./paths.ts";

describe("appLocations", () => {
  it("uses the folders next to app.asar in the packaged app", () => {
    const resources = resolve("/Programs/Fledge/resources");
    expect(
      appLocations({ packaged: true, resourcesPath: resources, appPath: join(resources, "app.asar") }),
    ).toEqual({ webDist: join(resources, "web"), tasksDir: join(resources, "tasks") });
  });

  it("uses the repository's folders when run from apps/desktop/dist/app", () => {
    const repo = resolve("/src/fledge-app");
    expect(
      appLocations({
        packaged: false,
        resourcesPath: join(repo, "node_modules", "electron", "dist", "resources"),
        appPath: join(repo, "apps", "desktop", "dist", "app"),
      }),
    ).toEqual({ webDist: join(repo, "apps", "web", "dist"), tasksDir: join(repo, "examples", "tasks") });
  });
});

describe("unpackedPath (node-pty's helper on macOS)", () => {
  it("points from inside app.asar to the unpacked copy next to it", () => {
    expect(unpackedPath("/Applications/Fledge.app/Contents/Resources/app.asar/node_modules/node-pty")).toBe(
      "/Applications/Fledge.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty",
    );
    expect(unpackedPath("C:\\Fledge\\resources\\app.asar\\node_modules\\node-pty")).toBe(
      "C:\\Fledge\\resources\\app.asar.unpacked\\node_modules\\node-pty",
    );
  });

  it("leaves other paths alone, including ones already unpacked", () => {
    const repo = "/src/fledge/node_modules/.pnpm/node-pty@1.1.0/node_modules/node-pty";
    expect(unpackedPath(repo)).toBe(repo);
    const unpacked = "/x/app.asar.unpacked/node_modules/node-pty";
    expect(unpackedPath(unpacked)).toBe(unpacked);
    expect(unpackedPath("/x/my-app.asar-notes/node-pty")).toBe("/x/my-app.asar-notes/node-pty");
  });
});

describe("profileDir", () => {
  it("keeps Electron's profile inside FLEDGE_HOME when it is set", () => {
    expect(profileDir({ FLEDGE_HOME: "scratch/home" })).toBe(join(resolve("scratch/home"), "desktop"));
  });

  it("leaves the system default otherwise", () => {
    expect(profileDir({})).toBeNull();
    expect(profileDir({ FLEDGE_HOME: "  " })).toBeNull();
  });
});
