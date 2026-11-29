# Room protocol test vectors

Language-neutral cases for [docs/room-protocol.md](../../../docs/room-protocol.md). The TypeScript
in `packages/core` passes all of them (`packages/core/src/room/vectors.test.ts`); the rooms service
must too. Every file is UTF-8 JSON.

**The keys in `test-keys.json` are public. They are for tests only. Never trust them, pin them or
sign anything real with them.**

| File | What to check |
| --- | --- |
| `canonical-json.json` | For each case: parse `inputJson` with your JSON parser, write it as canonical JSON, and compare with `canonical`, its UTF-8 bytes as hex (`utf8Hex`), and their sha256 (`sha256`). Covers key order by UTF-16 code unit, string escapes, lone surrogates, raw UTF-8 and number formatting. |
| `event-chain.json` | A 13-event interview log. For each event, the canonical JSON of its nine fields other than `hash` must equal `expected[i].hashInput`, its sha256 hex must equal `hash`, and each `prev` must be the previous `hash`. |
| `consent.json` | `cases`: each `descriptor` parses strictly, written as canonical JSON equals `canonical`, and its sha256 hex equals `hash`. They cover every `company.verification` kind: unverified, DNS, and by hand with and without a domain. `rejected`: descriptors a strict parser must refuse, each wrong only in `company` (no verification, verified without a method, DNS with a null domain, an upper-case, non-ASCII or over-long domain, an IP address, an unknown status or method, a loose time, an extra key). |
| `join-codes.json` | `valid`: normalising `input` gives `code`. `rejected`: normalising `input` fails with `reason` (`length`, `prefix` or `character`). `generated`: six random bytes (`randomBytesHex`) give `code`. |
| `test-keys.json` | Two Ed25519 key pairs: the 32-byte private seed (`seedHex`), the public key (base64url) and the key id. `record` is the key as it appears in a published key set. |
| `witness.json` | The log from `event-chain.json` witnessed with test key 1. For each receipt, the signed bytes (`signingInput`, as text) and the receipt hash. Signing `signingInput` with test key 1 must give exactly `receipt.sig` (Ed25519 is deterministic). Same for the certificate. `bundleWitness` is the bundle section. |
| `hygiene.json` | Event sanitising, which the app runs on every event before hashing. `texts`: sanitising `text` (secret redaction, then the 16 KB cut counted in UTF-16 code units) gives `sanitized`. `descriptors`: whether a consent descriptor comes out of sanitising unchanged (`survives`) and, if not, the dotted paths that change. The app refuses a descriptor that does not survive, because `room.joined` records it; the service should refuse to create such an interview. `patterns` explains the JavaScript regular expression details a Python port must copy. Path scrubbing is machine-specific and not covered. |
| `tamper.json` | Cases built from that interview. In each, `events` and `witness` are the case's own, or `baseEvents` and `baseWitness` when they say `"base"`. Run verification with `trustedKeys` (or the case's own `trustedKeys`) and compare the first failure with `expected.code` and `expected.seq` (both null when `expected.ok`). When ok, `lateSeqs` and `unwitnessedSeqs` list late and unwitnessed events. `expected.level` is the trust level the app derives; the service does not need to compute it. |

The service implements the witnessing side: canonical JSON, event hashes, consent hashes, join
codes, receipt and certificate signing, and the descriptor check in `hygiene.json`. Running `verifyWitness` over `tamper.json` is the best check
that your receipts and certificates are what verifiers expect.

## Regenerating

The files are built by `packages/core/src/room/vectors.ts`. After a deliberate change to the format:

```
node packages/core/src/room/vectors.ts --write
```

A test fails whenever the committed files differ from what the code produces, so a change to a
hash, a signature or a failure code cannot slip in unnoticed. Changing a vector is a protocol change:
tell the service team.
