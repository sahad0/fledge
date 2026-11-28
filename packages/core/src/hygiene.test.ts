import { describe, expect, it } from "vitest";

import { boundedJson, MAX_TEXT_CHARS, redactSecrets, sanitizeData, truncateText } from "./hygiene.ts";

describe("redactSecrets", () => {
  it.each([
    ["Authorization: Bearer abcdefghijklmnop.qrstuv", "Authorization: Bearer [REDACTED]"],
    ["key sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "key [REDACTED]"],
    ["token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "token [REDACTED]"],
    ["aws AKIAABCDEFGHIJKLMNOP", "aws [REDACTED]"],
    ["export OPENAI_API_KEY=abc123def456ghi789", "export OPENAI_API_KEY=[REDACTED]"],
    [
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\nafter",
      "[REDACTED PRIVATE KEY]\nafter",
    ],
  ])("redacts %s", (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it.each(["max_tokens = 4096", "password: string", "const token = getToken();"])(
    "keeps ordinary code: %s",
    (input) => {
      expect(redactSecrets(input)).toBe(input);
    },
  );
});

describe("sanitizeData", () => {
  it("redacts and truncates every nested string at 16 KB", () => {
    const long = "y".repeat(MAX_TEXT_CHARS + 10);
    expect(
      sanitizeData({ text: long, nested: [{ header: "Bearer abcdefghijklmnop" }], count: 3 }),
    ).toEqual({
      text: truncateText(long),
      nested: [{ header: "Bearer [REDACTED]" }],
      count: 3,
    });
    expect(truncateText(long).endsWith("\n[truncated 10 chars]")).toBe(true);
    expect(MAX_TEXT_CHARS).toBe(16 * 1024);
  });
});

describe("boundedJson", () => {
  it("keeps small payloads as JSON and turns huge ones into truncated text", () => {
    expect(boundedJson({ a: 1, b: [true, null] })).toEqual({ a: 1, b: [true, null] });
    expect(boundedJson(undefined)).toBeNull();
    const huge = boundedJson({ items: Array.from({ length: 5000 }, (_, i) => `item-${i}`) });
    expect(typeof huge).toBe("string");
    expect((huge as string).length).toBeLessThan(MAX_TEXT_CHARS + 100);
  });
});
