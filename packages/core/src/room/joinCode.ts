// Join codes such as FLG-7K2-QXM: six random characters from Crockford's base32 alphabet, shown
// with a fixed prefix and two dashes. People read them aloud and type them, so parsing forgives
// case, spacing, missing dashes and the usual look-alike letters.

export const JOIN_CODE_PREFIX = "FLG";
/** Crockford base32: digits and letters without I, L, O and U. */
export const JOIN_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const JOIN_CODE_LENGTH = 6;
/** `FLG-` then two groups of three. */
export const JOIN_CODE_PATTERN = /^FLG-[0-9A-HJKMNP-TV-Z]{3}-[0-9A-HJKMNP-TV-Z]{3}$/;

/** Look-alikes typed by mistake, mapped to the character they stand for. */
const LOOK_ALIKES: Readonly<Record<string, string>> = { I: "1", L: "1", O: "0", U: "V" };
/** Separators people put in or leave out. */
const SEPARATORS = new RegExp("[ \\t\\r\\n\\-_.\\u2010-\\u2015\\u2212]", "g");

export type JoinCodeResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: "length" | "prefix" | "character" };

const format = (body: string) => `${JOIN_CODE_PREFIX}-${body.slice(0, 3)}-${body.slice(3)}`;

/** A fresh code from a cryptographic random source. 32^6, about 1.07 billion codes. */
export function generateJoinCode(random: (bytes: Uint8Array<ArrayBuffer>) => void = (bytes) => crypto.getRandomValues(bytes)): string {
  const bytes = new Uint8Array(JOIN_CODE_LENGTH);
  random(bytes);
  // 256 is a multiple of 32, so the low five bits of a uniform byte are uniform.
  return format(Array.from(bytes, (byte) => JOIN_CODE_ALPHABET[byte & 31]!).join(""));
}

/**
 * Turns what someone typed into the canonical `FLG-XXX-XXX`, or says why it cannot be a code.
 * Steps, in order: Unicode NFKC (so full-width characters count), ASCII upper case, drop
 * separators (space, tab, CR, LF, `-`, `_`, `.`, U+2010 to U+2015, U+2212), map I and L to 1,
 * O to 0 and U to V. Nine characters left must start with `FLG` (now `F1G`), which is dropped.
 * Then exactly six characters must remain, all from the alphabet.
 */
export function normalizeJoinCode(input: string): JoinCodeResult {
  // Lengths count Unicode code points, and only ASCII letters change case, so every language
  // gets the same answer.
  const cleaned = input
    .normalize("NFKC")
    .replace(/[a-z]/g, (char) => char.toUpperCase())
    .replace(SEPARATORS, "");
  const mapped = Array.from(cleaned, (char) => LOOK_ALIKES[char] ?? char);
  // The prefix is checked after mapping, so "F1G" (a typed L read as 1) is a prefix too.
  if (mapped.length === JOIN_CODE_LENGTH + 3 && mapped.slice(0, 3).join("") !== "F1G") {
    return { ok: false, reason: "prefix" };
  }
  const body = mapped.length === JOIN_CODE_LENGTH + 3 ? mapped.slice(3) : mapped;
  if (body.length !== JOIN_CODE_LENGTH) return { ok: false, reason: "length" };
  if (!body.every((char) => JOIN_CODE_ALPHABET.includes(char))) return { ok: false, reason: "character" };
  return { ok: true, code: format(body.join("")) };
}

/** True only for a code already in canonical form. */
export const isCanonicalJoinCode = (code: string): boolean => JOIN_CODE_PATTERN.test(code);
