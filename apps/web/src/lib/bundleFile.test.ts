import { describe, expect, it } from "vitest";

import { BUNDLE_MAX_BYTES, readBundleFile } from "./bundleFile.ts";

const file = (text: string) => new Blob([text], { type: "application/json" });

describe("readBundleFile", () => {
  it("accepts a bundle and returns its parsed JSON", async () => {
    const result = await readBundleFile(file(JSON.stringify({ format: "fledge.bundle", events: [] })));
    expect(result).toEqual({ ok: true, bundle: { format: "fledge.bundle", events: [] } });
  });
  it("refuses empty and oversized files without reading them", async () => {
    expect(await readBundleFile(file(""))).toEqual({ ok: false, problem: "empty" });
    let read = false;
    const huge = { size: BUNDLE_MAX_BYTES + 1, text: async () => ((read = true), "{}") };
    expect(await readBundleFile(huge)).toEqual({ ok: false, problem: "too_large" });
    expect(read).toBe(false);
  });
  it("tells text that is not JSON from JSON that is not a bundle", async () => {
    expect(await readBundleFile(file("%PDF-1.7"))).toEqual({ ok: false, problem: "not_json" });
    expect(await readBundleFile(file("[1, 2]"))).toEqual({ ok: false, problem: "not_a_bundle" });
    expect(await readBundleFile(file('{"format":"other"}'))).toEqual({ ok: false, problem: "not_a_bundle" });
  });
});
