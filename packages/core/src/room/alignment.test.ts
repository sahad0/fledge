// Points where the spec, the TypeScript reference and the Python service were brought into line.
import { describe, expect, it } from "vitest";

import { hashConsent } from "./consent.ts";
import { Hello, JoinResponse, ROOM_ERROR_CODES } from "./messages.ts";
import { descriptorOriginMatches, isAllowedRoomSocketUrl, parseServiceOrigin } from "./origin.ts";
import { checkDescriptorSanitizing } from "./sanitizing.ts";
import { assessTrust } from "./trust.ts";
import { buildTestVectors, consentDescriptor, testKeys } from "./vectors.ts";

const joinResponse = (wsUrl: string, token = "t".repeat(43)) => ({
  interviewId: "iv_1",
  participantId: "p_1",
  token,
  tokenExpiresAt: "2026-11-02T09:00:00.000Z",
  wsUrl,
  preview: { companyName: "Acme" },
});
const hello = (token: string) => ({
  v: 1,
  type: "hello",
  id: "h1",
  body: { protocol: 1, role: "candidate", token, client: { name: "fledge", version: "1" } },
});

describe("room tokens", () => {
  it("are 43 to 256 base64url characters in hello and in the join response alike", () => {
    for (const [length, ok] of [[42, false], [43, true], [256, true], [257, false]] as const) {
      expect(Hello.safeParse(hello("A".repeat(length))).success, `hello ${length}`).toBe(ok);
      expect(JoinResponse.safeParse(joinResponse("wss://rooms.example.com/v1/room", "A".repeat(length))).success, `join ${length}`).toBe(ok);
    }
  });
});

describe("where the app may connect", () => {
  it("allows ws:// only on a loopback host", () => {
    for (const url of ["wss://rooms.example.com/v1/room", "ws://localhost:8080/v1/room", "ws://127.0.0.1:9/v1/room", "ws://[::1]:9/v1/room", "ws://LOCALHOST/x"]) {
      expect(isAllowedRoomSocketUrl(url), url).toBe(true);
      expect(JoinResponse.safeParse(joinResponse(url)).success, url).toBe(true);
    }
    for (const url of ["ws://rooms.example.com/v1/room", "ws://127.0.0.2/x", "ws://localhost.example.com/x", "http://localhost/x", "https://rooms.example.com", "wss://user:pw@rooms.example.com/x", "wss://a b/x", ""]) {
      expect(isAllowedRoomSocketUrl(url), url).toBe(false);
      expect(JoinResponse.safeParse(joinResponse(url)).success, url).toBe(false);
    }
  });

  it("takes a service address as an https origin, or http on loopback", () => {
    expect(parseServiceOrigin("https://rooms.example.com/")).toBe("https://rooms.example.com");
    expect(parseServiceOrigin("http://127.0.0.1:8123")).toBe("http://127.0.0.1:8123");
    expect(parseServiceOrigin("http://[::1]:8123")).toBe("http://[::1]:8123");
    for (const bad of ["http://rooms.example.com", "https://rooms.example.com/v1", "https://rooms.example.com?x=1", "ftp://x", "rooms.example.com", "https://u:p@x.com"]) {
      expect(parseServiceOrigin(bad), bad).toBeNull();
    }
  });

  it("matches the descriptor's origin to the service joined, allowing https for a loopback http service", () => {
    expect(descriptorOriginMatches("https://rooms.example.com", "https://rooms.example.com")).toBe(true);
    expect(descriptorOriginMatches("https://rooms.example.com", "https://evil.example.com")).toBe(false);
    expect(descriptorOriginMatches("https://127.0.0.1:8123", "http://127.0.0.1:8123")).toBe(true);
    expect(descriptorOriginMatches("https://127.0.0.1:8124", "http://127.0.0.1:8123")).toBe(false);
    expect(descriptorOriginMatches("https://rooms.example.com", "http://127.0.0.1:8123")).toBe(false);
  });
});

describe("error codes", () => {
  it("no longer list the unused paused code", () => {
    expect(ROOM_ERROR_CODES).not.toContain("paused");
  });
});

describe("descriptor sanitising", () => {
  it("passes an ordinary descriptor and names what redaction or path scrubbing would change", async () => {
    const { witness } = await testKeys();
    const plain = consentDescriptor(witness.keyId);
    expect(checkDescriptorSanitizing(plain)).toEqual({ ok: true, changed: [] });
    const secret = consentDescriptor(witness.keyId, { task: { title: "t", summary: "token=abc123def456ghi", timeLimitMinutes: null } });
    expect(checkDescriptorSanitizing(secret)).toEqual({ ok: false, changed: ["task.summary"] });
    const pathy = consentDescriptor(witness.keyId, { task: { title: "t", summary: "Open C:\\Users\\sam\\notes.txt", timeLimitMinutes: null } });
    expect(checkDescriptorSanitizing(pathy).ok).toBe(true);
    expect(checkDescriptorSanitizing(pathy, { workspaceRoot: "C:\\work\\x", home: "C:\\Users\\sam" })).toEqual({ ok: false, changed: ["task.summary"] });
    expect(await hashConsent(plain)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("trust with a service this copy of Fledge does not know", () => {
  it("verifies with the service's own keys but never reads as plain witnessed", async () => {
    const vectors = (await buildTestVectors()) as Record<string, any>;
    const { witness: key } = await testKeys();
    const tamper = vectors["tamper.json"];
    const events = tamper.baseEvents;
    const witness = tamper.baseWitness;

    const unknown = await assessTrust({ events, witness, trustedKeys: [] });
    expect(unknown.level).toBe("self-recorded");
    expect(unknown.witness?.failure?.code).toBe("unknown_key");
    // Not knowing the signer is not a failed check: say so plainly, without suggesting tampering.
    expect(unknown.check).toBe("unchecked");
    expect(unknown.reasons.join(" ")).toMatch(/cannot check the witness: it does not know the rooms service that signed this log/);
    expect(unknown.reasons.join(" ")).toMatch(/The log itself is intact/);
    expect(unknown.reasons.join(" ")).not.toMatch(/fail|does not verify/);
    // A check that really fails keeps strong words.
    const badSig = structuredClone(witness);
    badSig.receipts[2].receivedAt = "2026-11-02T09:00:51.000Z";
    const failed = await assessTrust({ events, witness: badSig, trustedKeys: [key.record] });
    expect(failed).toMatchObject({ level: "self-recorded", check: "failed" });
    expect(failed.reasons.join(" ")).toMatch(/^The witness check failed: .*may have been changed/);

    const unpinned = await assessTrust({ events, witness, trustedKeys: [], unpinnedServices: [{ origin: "https://rooms.example.test", keys: [key.record] }] });
    expect(unpinned.level).toBe("witnessed-unknown-service");
    expect(unpinned.signedBy).toEqual({ pinned: false, origin: "https://rooms.example.test" });
    expect(unpinned.reasons.join(" ")).toMatch(/does not know: https:\/\/rooms\.example\.test/);
    expect(unpinned.reasons.join(" ")).toMatch(/Anyone can run such a service/);

    const pinned = await assessTrust({ events, witness, trustedKeys: [key.record], unpinnedServices: [{ origin: "https://x.test", keys: [key.record] }] });
    expect(pinned.level).toBe("witnessed");
    expect(pinned.signedBy).toEqual({ pinned: true, origin: null });

    // A tampered log stays self-recorded whichever keys are used.
    const altered = structuredClone(events);
    altered[4].data.additions = 7;
    const tampered = await assessTrust({ events: altered, witness, trustedKeys: [], unpinnedServices: [{ origin: "https://x.test", keys: [key.record] }] });
    expect(tampered.level).toBe("self-recorded");
  });
});
