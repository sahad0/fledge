/**
 * JSON with object keys sorted by UTF-16 code unit at every depth and no whitespace, so a hash
 * does not depend on the order a writer built the object in. `undefined` members are dropped, as
 * `JSON.stringify` drops them.
 */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${members.join(",")}}`;
};
