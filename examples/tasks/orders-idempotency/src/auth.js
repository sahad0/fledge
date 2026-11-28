import { HttpError } from "./http.js";

/**
 * The API client behind a request.
 * @param {import("node:http").IncomingMessage} req
 * @param {Map<string, string>} apiKeys  key -> client id
 */
export function authenticate(req, apiKeys) {
  const key = req.headers["x-api-key"];
  const clientId = typeof key === "string" ? apiKeys.get(key) : undefined;
  if (clientId === undefined) throw new HttpError(401, "unauthorized", "Missing or unknown X-Api-Key.");
  return clientId;
}
