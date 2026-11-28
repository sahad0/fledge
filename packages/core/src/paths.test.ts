import { describe, expect, it } from "vitest";

import { detectTestRun } from "./detectors.ts";
import { isSecretPath, pathScrubber, scrubPaths } from "./paths.ts";

describe("pathScrubber", () => {
  const scrub = pathScrubber("C:\\Users\\dev\\Documents\\cart", "C:\\Users\\dev");

  it("replaces the workspace in either slash style and any drive case, then the home folder", () => {
    expect(scrub("cd C:\\Users\\dev\\Documents\\cart && npm test")).toBe("cd <workspace> && npm test");
    expect(scrub("at c:/users/dev/documents/cart/src/cart.js:4:7")).toBe("at <workspace>/src/cart.js:4:7");
    expect(scrub("npm cache in C:\\Users\\dev\\AppData\\Local\\npm-cache")).toBe("npm cache in ~\\AppData\\Local\\npm-cache");
    expect(scrub('{"file_path":"C:\\\\Users\\\\dev\\\\Documents\\\\cart\\\\src\\\\cart.js"}')).toBe(
      '{"file_path":"<workspace>\\\\src\\\\cart.js"}',
    );
    // A sibling folder that only starts with the same name is not the workspace.
    expect(scrub("C:\\Users\\dev\\Documents\\cart2\\x")).toBe("~\\Documents\\cart2\\x");
    expect(scrub("C:\\Users\\dev\\Documents\\cart.old")).toBe("~\\Documents\\cart.old");
    expect(scrub("Tests live in C:\\Users\\dev\\Documents\\cart.")).toBe("Tests live in <workspace>.");
  });

  it("makes a bare path inside the workspace relative", () => {
    expect(scrub("C:\\Users\\dev\\Documents\\cart\\src\\cart.js")).toBe("src/cart.js");
    expect(scrub("C:/USERS/dev/Documents/cart/test/a.test.js")).toBe("test/a.test.js");
    expect(scrub("C:\\Users\\dev\\Documents\\cart")).toBe("<workspace>");
    expect(scrub("C:\\Users\\dev\\Documents\\cart\\..\\other.txt")).toBe("<workspace>\\..\\other.txt");
  });

  it("handles POSIX paths case-sensitively and refuses to replace a filesystem root", () => {
    const posix = pathScrubber("/home/dev/work/cart", "/home/dev");
    expect(posix("cat /home/dev/work/cart/README.md /home/dev/.npmrc /HOME/dev/x")).toBe(
      "cat <workspace>/README.md ~/.npmrc /HOME/dev/x",
    );
    expect(posix("/home/dev/work/cart/src/a.ts")).toBe("src/a.ts");
    expect(pathScrubber("C:\\", null)("C:\\Windows")).toBe("C:\\Windows");
    expect(pathScrubber("/", "/")("/etc/hosts")).toBe("/etc/hosts");
  });

  it("scrubs every string in event data and keeps detectors working on the result", () => {
    const data = scrubPaths(
      {
        command: "cd C:\\Users\\dev\\Documents\\cart; npm test",
        input: { file_path: "C:\\Users\\dev\\Documents\\cart\\src\\cart.js", lines: ["C:\\Users\\dev\\x"] },
        exitCode: 1,
      },
      "C:\\Users\\dev\\Documents\\cart",
      "C:\\Users\\dev",
    );
    expect(data).toEqual({
      command: "cd <workspace>; npm test",
      input: { file_path: "src/cart.js", lines: ["~\\x"] },
      exitCode: 1,
    });
    expect(detectTestRun(String(data.command), "ℹ tests 2\nℹ pass 2\nℹ fail 0\n")).toMatchObject({ passed: 2, failed: 0 });
  });
});

describe("isSecretPath", () => {
  it("knows secret file names and leaves ordinary ones alone", () => {
    for (const path of [".env", "config/.env.local", "certs/server.pem", "a.key", "x.p12", "x.PFX", "id_rsa", "id_rsa.pub", "id_ed25519", "app.keystore", "credentials.json", "secrets.yaml"]) {
      expect(isSecretPath(path), path).toBe(true);
    }
    for (const path of ["src/env.js", ".envrc", "keys.ts", "src/secret.ts", "README.md", "monkey.js"]) {
      expect(isSecretPath(path), path).toBe(false);
    }
  });
});
