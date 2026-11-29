// The witness keys this release of Fledge trusts, pinned in the app (docs/room-protocol.md 15.3).
// A verifier never trusts a key because a bundle or a service offers it.
import type { WitnessPublicKey } from "./witness.ts";

/**
 * Production rooms service keys. Empty until a production service exists: until then every
 * service is one this copy of Fledge does not know, and logs it signs are assessed as
 * `witnessed-unknown-service` at best.
 */
export const PINNED_WITNESS_KEYS: ReadonlyArray<WitnessPublicKey> = [];
