import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { canonicalJson } from "../canonicalJson.ts";
import type { FledgeEvent } from "../events.ts";
import { findChainBreak, hashEvent } from "../node.ts";
import { ConsentDescriptor, hashConsent } from "./consent.ts";
import { eventHash, sha256HexAsync, toHex, utf8 } from "./crypto.ts";
import { generateJoinCode, normalizeJoinCode } from "./joinCode.ts";
import { sanitizeData } from "../hygiene.ts";
import { checkDescriptorSanitizing } from "./sanitizing.ts";
import { assessTrust } from "./trust.ts";
import { buildTestVectors, vectorFileText } from "./vectors.ts";
import { receiptHash, signingBytes, verifyWitness, type WitnessPublicKey } from "./witness.ts";

const DIR = join(import.meta.dirname, "..", "..", "test-vectors");
const read = (name: string) => JSON.parse(readFileSync(join(DIR, name), "utf8")) as Record<string, unknown> & { cases: any[] };

describe("committed test vectors", () => {
  it("are exactly what the code produces (regenerate with: node packages/core/src/room/vectors.ts --write)", async () => {
    const built = await buildTestVectors();
    for (const [name, value] of Object.entries(built)) {
      expect(readFileSync(join(DIR, name), "utf8").replaceAll("\r\n", "\n"), name).toBe(vectorFileText(value));
    }
  });

  it("canonical JSON: bytes and sha256 match", async () => {
    for (const vector of read("canonical-json.json").cases) {
      const canonical = canonicalJson(JSON.parse(vector.inputJson));
      expect(canonical, vector.name).toBe(vector.canonical);
      expect(toHex(utf8(canonical)), vector.name).toBe(vector.utf8Hex);
      expect(await sha256HexAsync(canonical), vector.name).toBe(vector.sha256);
    }
  });

  it("event chain: the Node and the browser-safe hash agree with every expected hash", async () => {
    const vector = read("event-chain.json") as unknown as { events: FledgeEvent[]; expected: { seq: number; hashInput: string; hash: string }[] };
    expect(findChainBreak(vector.events)).toBeNull();
    for (const [index, event] of vector.events.entries()) {
      const expected = vector.expected[index]!;
      expect(hashEvent(event)).toBe(expected.hash);
      expect(await eventHash(event)).toBe(expected.hash);
      expect(await sha256HexAsync(expected.hashInput)).toBe(expected.hash);
    }
  });

  it("consent descriptors: parse strictly and hash as expected", async () => {
    for (const vector of read("consent.json").cases) {
      const descriptor = ConsentDescriptor.parse(vector.descriptor);
      expect(canonicalJson(descriptor)).toBe(vector.canonical);
      expect(await hashConsent(descriptor)).toBe(vector.hash);
    }
    const file = read("consent.json") as unknown as { cases: { descriptor: { company: { verification: { status: string; method?: string; domain?: string | null } } } }[]; rejected: { name: string; descriptor: unknown }[] };
    // Every kind of statement is covered: unverified, dns, manual with and without a domain.
    const kinds = new Set(file.cases.map(({ descriptor: { company: { verification: v } } }) => `${v.status}:${v.method ?? ""}:${v.domain === null ? "null" : "domain"}`));
    expect([...kinds].sort()).toEqual(["unverified::domain", "verified:dns:domain", "verified:manual:domain", "verified:manual:null"].sort());
    expect(file.rejected.length).toBeGreaterThanOrEqual(10);
    for (const vector of file.rejected) expect(ConsentDescriptor.safeParse(vector.descriptor).success, vector.name).toBe(false);
  });

  it("join codes: normalise, reject and generate as listed", () => {
    const vector = read("join-codes.json") as unknown as {
      valid: { input: string; code: string }[];
      rejected: { input: string; reason: string }[];
      generated: { randomBytesHex: string; code: string }[];
    };
    for (const { input, code } of vector.valid) expect(normalizeJoinCode(input), JSON.stringify(input)).toEqual({ ok: true, code });
    for (const { input, reason } of vector.rejected) expect(normalizeJoinCode(input), JSON.stringify(input)).toEqual({ ok: false, reason });
    for (const { randomBytesHex, code } of vector.generated) {
      const bytes = Uint8Array.from(randomBytesHex.match(/../g)!, (pair) => Number.parseInt(pair, 16));
      expect(generateJoinCode((target) => target.set(bytes))).toBe(code);
    }
  });

  it("receipts and certificate: signing input and receipt hashes match", async () => {
    const vector = read("witness.json") as unknown as {
      receipts: { receipt: any; signingInput: string; receiptHash: string }[];
      certificate: { certificate: any; signingInput: string };
    };
    for (const { receipt, signingInput, receiptHash: expected } of vector.receipts) {
      expect(new TextDecoder().decode(signingBytes(receipt))).toBe(signingInput);
      expect(await receiptHash(receipt)).toBe(expected);
    }
    expect(new TextDecoder().decode(signingBytes(vector.certificate.certificate))).toBe(vector.certificate.signingInput);
  });

  it("tamper cases fail with the expected reason and trust level", async () => {
    const file = read("tamper.json") as unknown as {
      trustedKeys: WitnessPublicKey[];
      baseEvents: FledgeEvent[];
      baseWitness: unknown;
      cases: {
        name: string;
        events: FledgeEvent[] | "base";
        witness: unknown;
        trustedKeys?: WitnessPublicKey[];
        expected: { ok: boolean; code: string | null; seq: number | null; level: string; lateSeqs?: number[]; unwitnessedSeqs?: number[] };
      }[];
    };
    expect(file.cases.length).toBeGreaterThanOrEqual(18);
    for (const vector of file.cases) {
      const events = vector.events === "base" ? file.baseEvents : vector.events;
      const witness = vector.witness === "base" ? file.baseWitness : vector.witness;
      const keys = vector.trustedKeys ?? file.trustedKeys;
      const result = await verifyWitness(events, witness, keys);
      expect({ ok: result.ok, code: result.failure?.code ?? null, seq: result.failure?.seq ?? null }, vector.name).toEqual({
        ok: vector.expected.ok,
        code: vector.expected.code,
        seq: vector.expected.seq,
      });
      if (vector.expected.lateSeqs !== undefined) expect(result.late.map((late) => late.seq), vector.name).toEqual(vector.expected.lateSeqs);
      if (vector.expected.unwitnessedSeqs !== undefined) expect(result.unwitnessedSeqs, vector.name).toEqual(vector.expected.unwitnessedSeqs);
      const trust = await assessTrust({ events, witness, trustedKeys: keys });
      expect(trust.level, vector.name).toBe(vector.expected.level);
      expect(trust.reasons.length, vector.name).toBeGreaterThan(0);
    }
  });

  it("hygiene: sanitising gives the expected text, and descriptors survive or not as listed", () => {
    const file = read("hygiene.json") as unknown as {
      texts: { name: string; text: string; sanitized: string; unchanged: boolean }[];
      descriptors: { name: string; descriptor: unknown; survives: boolean; changed: string[] }[];
    };
    expect(file.texts.length).toBeGreaterThanOrEqual(15);
    for (const vector of file.texts) {
      expect((sanitizeData({ text: vector.text }) as { text: string }).text, vector.name).toBe(vector.sanitized);
      expect(vector.unchanged, vector.name).toBe(vector.text === vector.sanitized);
    }
    expect(file.descriptors.some((vector) => vector.survives)).toBe(true);
    expect(file.descriptors.some((vector) => !vector.survives)).toBe(true);
    for (const vector of file.descriptors) {
      ConsentDescriptor.parse(vector.descriptor);
      expect(checkDescriptorSanitizing(vector.descriptor), vector.name).toEqual({ ok: vector.survives, changed: vector.changed });
    }
  });

  it("marks the test keys as test-only", () => {
    const keys = read("test-keys.json") as unknown as { warning: string };
    expect(keys.warning).toMatch(/^TEST ONLY/);
  });
});
