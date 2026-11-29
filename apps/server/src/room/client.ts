// HTTP calls to a rooms service: the join call and its published witness keys. Only ever made
// because the user started a join, and only to the service they chose.
import {
  JoinError,
  JoinResponse,
  WitnessKeySet,
  type JoinRequest,
  type WitnessKeySet as WitnessKeySetType,
} from "@fledge/core";

import { ApiError } from "../errors.ts";

const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 256 * 1024;

export type Fetch = typeof fetch;

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new Error("response too large");
  return JSON.parse(text);
}

const unreachable = (origin: string, detail: string) =>
  new ApiError(502, "room_service_error", `Could not reach the rooms service at ${origin}: ${detail}`);

/** `POST /v1/join`. Maps the service's errors to the local API's. */
export async function postJoin(fetcher: Fetch, origin: string, request: JoinRequest): Promise<JoinResponse> {
  let response: Response;
  try {
    response = await fetcher(`${origin}/v1/join`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(request),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw unreachable(origin, (error as Error).message);
  }
  let body: unknown;
  try {
    body = await readJson(response);
  } catch {
    throw unreachable(origin, `it answered ${response.status} without JSON`);
  }
  if (response.ok) {
    const parsed = JoinResponse.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(502, "room_service_error", "The rooms service answered the join with something Fledge cannot use.", parsed.error.issues);
    }
    return parsed.data;
  }
  const error = JoinError.safeParse(body);
  if (!error.success) throw unreachable(origin, `it answered ${response.status}`);
  const { code, message, retryAfterMs } = error.data.error;
  switch (code) {
    case "code_malformed":
      throw new ApiError(400, "room_code_malformed", message);
    case "code_invalid":
      throw new ApiError(404, "room_code_invalid", "That code does not work. Check it with the person who sent it.");
    case "rate_limited":
      throw new ApiError(429, "room_rate_limited", message, { retryAfterMs });
    default:
      throw new ApiError(502, "room_service_error", `The rooms service refused the join: ${message}`);
  }
}

/** The service's published witness keys, or a reason they could not be had. */
export async function fetchKeySet(fetcher: Fetch, origin: string): Promise<{ keySet: WitnessKeySetType | null; problem: string | null }> {
  try {
    const response = await fetcher(`${origin}/.well-known/fledge-witness-keys.json`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { keySet: null, problem: `the service answered ${response.status} for its witness keys` };
    const parsed = WitnessKeySet.safeParse(await readJson(response));
    if (!parsed.success) return { keySet: null, problem: "the service's published witness keys are not in the expected format" };
    return { keySet: parsed.data, problem: null };
  } catch (error) {
    return { keySet: null, problem: `its witness keys could not be fetched (${(error as Error).message})` };
  }
}
