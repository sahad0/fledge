import type * as Core from "@fledge/core";

// Runtime values from the contract, copied so the UI bundle does not pull in @fledge/core's zod
// schemas. The type annotations fail to compile if api.ts changes these strings.

const WS_PROTOCOL: typeof Core.WS_PROTOCOL = "fledge.v1";
const WS_TOKEN_PROTOCOL_PREFIX: typeof Core.WS_TOKEN_PROTOCOL_PREFIX = "fledge.token.";

/** The exact text the delete-everything route needs, so nothing erases all sessions by accident. */
export const DELETE_ALL_CONFIRMATION: typeof Core.DELETE_ALL_CONFIRMATION = "delete all my Fledge data";

/** Longest candidate note the server accepts, in characters. */
export const NOTE_MAX_CHARS: typeof Core.NOTE_MAX_CHARS = 2_000;

/** Browsers cannot set headers on a WebSocket, so the token rides in a second subprotocol. */
export const wsProtocols = (token: string): string[] => [WS_PROTOCOL, `${WS_TOKEN_PROTOCOL_PREFIX}${token}`];

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Terminal colour and cursor codes removed, for showing captured output as plain text. */
export const stripAnsi = (text: string): string => text.replace(ANSI, "");
