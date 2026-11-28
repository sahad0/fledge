// Reading a shared report file picked from disk, before it goes to the server for checking.

/** The server refuses bundles over 20 MB (BUNDLE_MAX_BYTES in the contract). */
export const BUNDLE_MAX_BYTES = 20 * 1024 * 1024;

export type BundleFileProblem = "empty" | "too_large" | "not_json" | "not_a_bundle";

export type BundleFileResult = { readonly ok: true; readonly bundle: unknown } | { readonly ok: false; readonly problem: BundleFileProblem };

export const BUNDLE_FILE_MESSAGES: Record<BundleFileProblem, string> = {
  empty: "That file is empty.",
  too_large: "That file is larger than 20 MB, so it cannot be a Fledge report file.",
  not_json: "That file is not a Fledge report file: it is not JSON.",
  not_a_bundle: "That file is JSON, but not a Fledge report file.",
};

/**
 * Size-checks, parses and loosely recognises a bundle. The server does the real validation and
 * verification; this only spares an upload that cannot succeed and gives a plainer message.
 */
export async function readBundleFile(file: Pick<Blob, "size" | "text">): Promise<BundleFileResult> {
  if (file.size === 0) return { ok: false, problem: "empty" };
  if (file.size > BUNDLE_MAX_BYTES) return { ok: false, problem: "too_large" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return { ok: false, problem: "not_json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || (parsed as { format?: unknown }).format !== "fledge.bundle") {
    return { ok: false, problem: "not_a_bundle" };
  }
  return { ok: true, bundle: parsed };
}
