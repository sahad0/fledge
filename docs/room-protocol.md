# Live room protocol and witnessed log (v1)

Status: specification for Fledge for Teams. The candidate's side is built into the Fledge server
(`apps/server/src/room/`, local API in [api.md](api.md#live-interview-rooms)); the rooms service is
a separate project. The room screens are not built yet. The reference code is in
[`packages/core/src/room/`](../packages/core/src/room) and the cross-language test vectors are in
[`packages/core/test-vectors/`](../packages/core/test-vectors).
If this page and the vectors disagree, the vectors are right and this page has a bug. If this page
and the TypeScript disagree on anything the vectors do not cover, raise it; do not guess.

This page is written for someone implementing the rooms service (in Python) without reading the
TypeScript. "Must" means the other side relies on it.

## Contents

1. [What a room is](#1-what-a-room-is)
2. [Rules that never bend](#2-rules-that-never-bend)
3. [Room states](#3-room-states)
4. [A normal interview, step by step](#4-a-normal-interview-step-by-step)
5. [Join codes and joining](#5-join-codes-and-joining)
6. [The WebSocket connection](#6-the-websocket-connection)
7. [Messages](#7-messages)
8. [Consent](#8-consent)
9. [What is shared](#9-what-is-shared)
10. [Pausing](#10-pausing)
11. [Room events in the candidate's log](#11-room-events-in-the-candidates-log)
12. [Canonical JSON and hashes](#12-canonical-json-and-hashes)
13. [Witnessing](#13-witnessing)
14. [Receipts and certificates](#14-receipts-and-certificates)
15. [Keys](#15-keys)
16. [Verifying a witnessed log](#16-verifying-a-witnessed-log)
17. [Trust levels](#17-trust-levels)
18. [Threats](#18-threats)
19. [Reserved for later](#19-reserved-for-later)
20. [Open questions](#20-open-questions)

## 1. What a room is

One interview, held live. Three kinds of people take part:

| Role | How many | Runs | Can |
| --- | --- | --- | --- |
| `candidate` | exactly one | the free Fledge app, on their own computer | do the work; is the only source of events |
| `interviewer` | one or more | a browser | watch, admit or deny the candidate, ask questions, offer snippets, set the timer, view workspace files, end the room |
| `observer` | zero or more | a browser | watch only |

Between them sits the **rooms service** (also "the service"): a cloud server that relays messages
and **witnesses** the log. Witnessing means: it receives each event as the candidate's app records
it, checks it, notes when it arrived, and signs a receipt. At the end it signs a certificate for the
whole session. Anyone with the service's public key can check those signatures later, offline.

The service never scores. Scoring stays in the app and is computed from the log, as today.

Interviewers and observers are called **staff** on this page. How staff sign in is out of scope;
this page assumes the service gives each staff browser a room token.

## 2. Rules that never bend

1. **No message can act on the candidate's computer.** No message type can run a command, write a
   file, or read anything outside the workspace. The candidate app accepts only the 15 message types
   listed in [7.3](#73-service-to-candidate) and refuses every other type, including types it does
   not know. A snippet is text the candidate may copy; the app never applies it.
2. **No hidden participants.** From admission on, the candidate sees everyone in the room: the
   consent descriptor lists them, and from consent on every change arrives as a `roster` message.
   Before admission a waiting candidate learns only the company name ([18](#18-threats)). The
   service must not send any shared content to a participant until the candidate's app has
   acknowledged a roster that includes them (`roster.ack`, [8.3](#83-roster-changes)).
3. **Nothing leaves before consent.** The app sends no event, digest or file until the candidate has
   consented to a descriptor and the app has sent `consent.give`.
4. **Never raw terminal bytes, never the screen.** Only recorded events (already secret-stripped and
   path-scrubbed before hashing) and, on request, workspace files under the rules in
   [9.2](#92-workspace-files).
5. **Interviewer notes never reach the candidate's machine.** No message in this protocol carries
   them. The service stores them through its own staff API.
6. **The service signs; it does not score, and it does not edit.** It cannot change an event without
   the change being detected, because every event is hash-chained and the candidate keeps the log.

## 3. Room states

| State | Meaning | Events flow? |
| --- | --- | --- |
| `created` | The interview and its join code exist. No candidate is admitted. | no |
| `waiting` | Someone is in the waiting room, or a candidate is admitted and has not consented yet. | no |
| `live` | The candidate consented. Events and digests flow; staff see content. | yes |
| `paused` | The candidate paused sharing. Digests flow; staff see no content. | digests only |
| `ended` | Over. Terminal. The service certifies. | final events only |

Transitions:

| From | To | Trigger |
| --- | --- | --- |
| `created` | `waiting` | a candidate joins the waiting room (`hello` with a waiting candidate's token) |
| `waiting` | `created` | every waiting candidate was denied or left, and none is admitted |
| `waiting` | `live` | the admitted candidate sends `consent.give` with the current descriptor hash |
| `waiting` | `ended` | an interviewer sends `room.end`; the interview expires; the admitted candidate sends `consent.decline` or `leave` |
| `live` | `paused` | the candidate sends `share.pause` |
| `paused` | `live` | the candidate sends `share.resume` |
| `created`, `live`, `paused` | `ended` | an interviewer sends `room.end`; the candidate sends `leave`; the interview expires; the service shuts the room |

A candidate losing its connection does not change the state. The roster shows it as
`connected: false` and the certificate records the gap (`disconnects`).

Messages that change the room are owed until the service shows it acted on them, and the app sends
them again on a new connection: `leave` until the room's state is `ended`; `consent.decline`, or a
waiting-room `leave`, until `room.ended` arrives or the service closes the connection normally
(1000); `session.final` until the certificate arrives. Each is harmless to repeat.

A candidate still in the waiting room who sends `leave` leaves the waiting room only: their token
stops working and the room does not end. A candidate who was admitted and sends `leave` ends the
room (`candidate_left`), with or without consent.

`ended` is final. After it, the candidate may still send `events` (until the certificate is
issued, [13.6](#136-the-end-and-the-grace-period)), `session.final`, `receipts.request`, `pong`,
`error`, `roster.ack` and `leave` (which changes nothing). The service answers anything else from
the candidate with `room_ended`, which is fatal (4410), and answers `events` with `room_ended` once
it has certified. A room in which the candidate never consented gets no certificate: there is no
ledger to certify.

## 4. A normal interview, step by step

```
Interviewer          Service                         Candidate app
    | create interview (staff API, out of scope)        |
    |<-- join code FLG-7K2-QXM, expires in 24 h         |
    |   (code given to the candidate by email, aloud)   |
    |                   |<-- POST /v1/join {code, displayName}
    |                   |--> {interviewId, participantId, token, wsUrl, preview}
    |                   |<-- WS open, hello {role: candidate, token}
    |                   |--> welcome {state: waiting} ; admission {waiting}
    |<-- waiting [{Sam}]|                                |
    |-- admit {Sam} --> |--> admission {admitted}        |
    |                   |--> consent.request {descriptor, descriptorHash}
    |                   |        app shows the descriptor; candidate agrees;
    |                   |        app starts a Fledge session: seq 0 session.start,
    |                   |        seq 1 room.joined (records the descriptor and its hash)
    |                   |<-- consent.give {descriptorHash, session}
    |<-- state live ----|--> state live                  |
    |                   |<-- events [seq 0, seq 1]       |
    |                   |--> receipts [r0, r1]           |
    |<-- feed [0, 1] ---|                                |
    |                   |<-- events [seq 2 prompt]  ...  (as each is recorded)
    |-- question.drop ->|--> question {text}             |  app shows it, records seq 5 room.question
    |                   |<-- events [seq 5]  --> receipts [r5]
    |                   |<-- share.pause (after sending seq 7 room.paused)
    |<-- state paused --|                                |
    |                   |<-- digests [{seq 8, prev, hash}]  --> receipts [r8, mode digest]
    |<-- feed.paused ---|                                |
    |                   |<-- share.resume ; events [seq 8 content] ; events [seq 9 room.resumed]
    |<-- feed [8, 9] ---|                                |
    |-- room.end ------>|--> room.ended                  |  app records room.ended, session.end
    |                   |<-- events [.., end] ; session.final {headSeq, headHash}
    |                   |--> certificate                 |  app stores it with the receipts
    |<-- certificate ---|                                |
```

Afterwards the candidate exports the report bundle as today. It now carries a `witness` section
with every receipt and the certificate ([14.4](#144-the-bundles-witness-section)). Anyone opening
the bundle can check it with the service's public key and nothing else.

## 5. Join codes and joining

### 5.1 Code format

A code is `FLG-` and two groups of three characters, such as `FLG-7K2-QXM`. The six characters
are drawn uniformly at random from Crockford's base32 alphabet:

```
0123456789ABCDEFGHJKMNPQRSTVWXYZ
```

That is 32^6, about 1.07 billion codes. Generation: take six bytes from a cryptographic random
source; each character is `ALPHABET[byte & 31]` (256 is a multiple of 32, so this is uniform).

### 5.2 Normalising what someone typed

People read codes aloud and type them. Both the app and the service normalise input the same way,
in this order:

1. Unicode NFKC (so full-width `ＦＬＧ` becomes `FLG`).
2. Upper-case ASCII letters `a` to `z` only. Other characters are left alone.
3. Remove these separators: space, tab, CR, LF, `-`, `_`, `.`, U+2010 to U+2015 (hyphens and
   dashes), U+2212 (minus).
4. Map look-alikes: `I` and `L` to `1`, `O` to `0`, `U` to `V`.
5. Count Unicode code points (not UTF-16 units). If there are nine, the first three must be `F1G`
   (that is `FLG` after step 4); drop them. If they are not, reject with `prefix`.
6. Exactly six must remain, else reject with `length`. Each must be in the alphabet, else reject
   with `character`.
7. The result is `FLG-` + first three + `-` + last three.

So `flg 7k2 qxm`, `7K2QXM` and `FLG–7K2—QXM` all give `FLG-7K2-QXM`. `join-codes.json` lists
valid, normalised and rejected cases.

### 5.3 Lifetime

A code belongs to one interview. It stops working at the first of: its expiry (the service sets it
when the interview is created; default 24 hours, at most 7 days), the moment a candidate is
admitted, or the end of the interview. A candidate who has been admitted reconnects with their
token, not the code. If an admitted candidate loses their token, an interviewer can reopen the code
through the staff API (out of scope here).

### 5.4 `POST /v1/join`

HTTPS, JSON body, no authentication.

Request (`JoinRequest`):

| Field | Type | Notes |
| --- | --- | --- |
| `code` | string, 1 to 64 | as typed; the service normalises it ([5.2](#52-normalising-what-someone-typed)) |
| `displayName` | string, 1 to 64 UTF-16 units | shown to staff in the waiting room; no control characters, no leading or trailing space |
| `client` | `{ name, version }`, strings 1 to 64 | the app's name and version |

Response 200 (`JoinResponse`):

| Field | Type | Notes |
| --- | --- | --- |
| `interviewId` | id | |
| `participantId` | id | this waiting candidate |
| `token` | string, base64url, 43 to 256 characters | at least 256 random bits; see [5.6](#56-room-tokens) |
| `tokenExpiresAt` | time | |
| `wsUrl` | `wss://` URL | where to connect next. `ws://` is allowed only when the host is `localhost`, `127.0.0.1` or `[::1]` (local development); the app refuses any other `ws://` |
| `preview` | `{ companyName }` | only this, so a guessed code learns little |

Errors (body `{ "error": { "code", "message", "retryAfterMs" } }`):

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `code_malformed` | the input does not normalise to a code. The app checks this itself first |
| 400 | `bad_request` | the body is not a valid `JoinRequest` |
| 404 | `code_invalid` | unknown, expired, already used, or the interview ended. **One code for all four**, with the same timing, so a guesser cannot tell them apart |
| 429 | `rate_limited` | see below, including a full waiting room; `Retry-After` header and `retryAfterMs` say how long to wait |

The service address the app joins through is an origin: `https://host[:port]`, or for local
development only `http://` on `localhost`, `127.0.0.1` or `[::1]`. The app refuses any other
plain-HTTP address. The Fledge app has no default service; the user names one with the join or
with `FLEDGE_ROOM_SERVICE`.

### 5.5 Join rate limits

The service must apply all of these:

- Per client IP address: at most 10 failed attempts in any 10 minutes, and at most 30 attempts in
  all. Beyond that, 429 until the window allows more.
- Across the whole service: when failed attempts exceed 600 a minute, every failed attempt waits
  1 second before its answer.
- Per code: at most 10 people in its waiting room at once. The 11th join gets 429 `rate_limited`
  with `retryAfterMs` 30,000, and no token.

With 10,000 live codes a single guess hits one with a chance of about 1 in 107,000. At 10 failures
per IP per 10 minutes, a guesser with 1,000 addresses expects one hit in roughly 18 hours, and a hit
only puts them in a waiting room that an interviewer must open, revealing the company name.

### 5.6 Room tokens

A room token is an opaque random string: at least 256 random bits as base64url, so 43 to 256
characters from `A-Z a-z 0-9 _ -`. Both the join response and `hello` hold it to that length. The
service stores only its sha256. It names one participant in one interview and their role. The
candidate's token comes from `POST /v1/join`; staff tokens come from the staff API. The candidate token stays valid until 24 hours
after the interview ends, so the app can fetch receipts and the certificate after a late reconnect.

Tokens never go in a URL. The client sends the token in its first WebSocket message, `hello`.
Only one connection per token is live at a time: a new `hello` with the same token closes the older
connection with `superseded` (4409).

## 6. The WebSocket connection

### 6.1 Opening

- URL: the `wsUrl` from the join response (candidate) or from the staff API.
- Subprotocol: `fledge.room.v1` (`Sec-WebSocket-Protocol`). The service refuses any other.
- Text frames only, each one JSON message in UTF-8. Binary frames close the connection with
  `bad_message` (4400).
- The client's first message must be `hello`, within 10 seconds, or the service closes with 4401.
- The service answers `hello` with `welcome`, or closes with 4401 (`unauthorized`), 4404
  (`not_found`) or 4410 (`room_ended`).

### 6.2 The envelope

Every message, both ways:

```json
{ "v": 1, "type": "question", "id": "m_8f2k", "re": "m_77", "body": { ... } }
```

| Field | Type | Notes |
| --- | --- | --- |
| `v` | `1` | protocol version. Any other value is `bad_message` |
| `type` | string | the message type. Each table in section 7 lists the types per direction |
| `id` | string, `[A-Za-z0-9_-]{1,64}` | unique per sender per connection |
| `re` | same, optional | the `id` of the message this answers (errors set it when they can) |
| `body` | object | per type; unknown fields in a body are ignored, never acted on |

Parsing order, which decides the error code: size, then JSON, then envelope, then reserved type
(`reserved_type`), then known type for this direction (`unknown_type`), then body
(`bad_message`). JSON parsing must reject `NaN`, `Infinity` and numbers that overflow a 64-bit
float. Python: `parse_constant` that raises catches only the words `NaN`, `Infinity` and
`-Infinity`; `1e400` goes to `parse_float` and becomes `inf`, and a 400-digit integer goes to
`parse_int`. So also pass a `parse_float` and a `parse_int` that raise when the value is not a
finite double (for example `math.isinf(float(text))`, catching `OverflowError` for integers). A
duplicate key keeps its last value, as both JavaScript's and Python's parsers do; senders must not
write duplicates.

### 6.3 Size limits

Sizes are UTF-8 bytes of the whole text frame.

| Direction | Limit |
| --- | --- |
| candidate to service, `events` | 1 MiB |
| candidate to service, any other (a file's content fits) | 4 MiB |
| staff to service | 64 KiB |
| service to candidate | 256 KiB |
| service to staff | 4 MiB |

Other limits: at most 256 events or digests per message. Questions at most 2,000 UTF-16 units;
snippets at most 16,384 (the same as one event text field, so a snippet is recorded whole). All
string length limits in this protocol count UTF-16 code units, as JavaScript does (Python:
`len(s.encode("utf-16-le", "surrogatepass")) // 2`; without `surrogatepass` a lone surrogate
raises).

The app keeps at most 1,024 events or digests sent and not yet answered by a receipt, and waits
for receipts before sending more. This is a rule for the app only: the service answers each
message before it reads the next one, so from its side nothing is ever outstanding, and it does not
enforce the number.

A frame over its limit is refused with `too_large`; the service closes with 4413.

### 6.4 Heartbeats and clocks

- The service sends `ping { serverTime }` every 15 seconds, and once right after `welcome`.
- The client answers at once with `pong { serverTime (echoed), clientTime }`.
- Either side that hears nothing from the other for 45 seconds closes the connection (service:
  4408 `heartbeat_timeout`) and, for the client, reconnects.
- The service estimates the candidate's clock offset from pongs (`estimateClockOffsetMs`): take the
  last 8 pongs; pick the one with the shortest round trip `rtt = receivedAt - serverTime`; offset is
  `clientTime - (serverTime + rtt / 2)`, in ms, rounded half up as `floor(x + 0.5)`. 0 before any
  pong. Each receipt carries the estimate current when its event arrived.

### 6.5 Reconnecting and resuming

- Back off 1, 2, 4, 8, 16, then 30 seconds between attempts, each with ±20% random jitter. Do not
  reconnect after 4401, 4403, 4404, 4410 or 4422.
- On reconnect the candidate sends `hello` again. `welcome.body.witness` says where witnessing
  stands: `nextSeq` (the first seq the service has not witnessed), `headHash` (hash of seq
  `nextSeq - 1`) and `receiptHead`.
- The app checks its own event `nextSeq - 1` has hash `headHash`. If not, its log is not the log
  the service witnessed: it stops sharing and tells the candidate (this is a fork, and should never
  happen).
- The app sends every event from `nextSeq` on, in order: as `events` when live, as `digests` when
  paused. Events recorded while offline arrive late, and receipts say so
  ([13.5](#135-late-events-and-clocks)).
- The app sends `receipts.request { fromSeq }` for any receipt it lacks. The service answers with
  the stored receipts, unchanged.
- After `welcome` to a candidate who has consented, the service sends the current `roster` (the
  app acknowledges it like any other, [8.3](#83-roster-changes)), then any `question`, `snippet`,
  `timer` and file requests that waited while the candidate was offline. If the room has ended it
  then sends `room.ended` again, and the `certificate` if there is one. A candidate admitted but
  not yet consented gets `admission { admitted }` and the current `consent.request` instead.
- **Staff connections.** A staff member joins the roster when their `hello` is welcomed and leaves
  it when that connection closes. Each of those is a roster change (a new `version`). A staff
  member who reconnects is therefore a new arrival: they get no content until the candidate has
  acknowledged a roster that includes them again, and then the whole shared log from seq 0. A full
  room (50 on the roster) refuses another staff `hello` with `forbidden` (4403).

### 6.6 Ordering

Each side processes one connection's messages in the order received. The candidate sends events in
seq order and never skips one. The service sends receipts in seq order. Staff see `feed` events in
seq order.

### 6.7 Message rate limits

Per staff participant: at most 30 `question.drop`, `snippet.drop` and `timer.set` a minute in all;
at most 60 file requests a minute with at most 4 unanswered. Over the limit the service answers
`error { code: rate_limited, fatal: false, retryAfterMs }` and drops the message.

### 6.8 Errors and close codes

`error` body: `code`, `message` (plain words, at most 500 characters), `fatal` (the sender closes
after it), `retryAfterMs` (or null), `seq` (for `seq_gap`: the seq to send next; for `fork` and
`chain_broken`: the seq concerned; otherwise null).

| `code` | Fatal | Close code | Meaning |
| --- | --- | --- | --- |
| `bad_message` | yes | 4400 | not JSON, not a v1 envelope, or a body that does not fit its type |
| `unknown_type` | no | | a type not valid in this direction; ignored |
| `reserved_type` | no | | a later-phase type ([19](#19-reserved-for-later)); ignored |
| `unauthorized` | yes | 4401 | no `hello`, a bad or expired token |
| `forbidden` | no, or yes when denied | 4403 | the role may not send this type; a denied candidate |
| `not_found` | yes | 4404 | no such interview |
| `heartbeat_timeout` | yes | 4408 | 45 seconds of silence |
| `superseded` | yes | 4409 | a newer connection with the same token |
| `room_ended` | yes | 4410 | the room has ended and the message needs a live room |
| `too_large` | yes | 4413 | over a size limit |
| `rate_limited` | no, or yes when it persists | 4429 when it persists | see 5.5 and 6.7. "Persists": a participant whose messages were refused for rate more than 30 times in 60 seconds gets this error as fatal, and the connection closes with 4429 |
| `witness_broken` | yes | 4422 | witnessing stopped after a fork or a broken chain; nothing more can be witnessed |
| `not_live` | no | | needs a `live` or `paused` room |
| `consent_required` | no | | events before `consent.give` |
| `consent_mismatch` | no | | `consent.give` with a hash that is not the current descriptor's; the service sends `consent.request` again |
| `wrong_session` | no | | an event whose `session` is not the bound session |
| `seq_gap` | no | | an event or digest after a missing one; resend from `seq` |
| `fork` | yes | 4422 | the same seq with a different hash |
| `chain_broken` | yes | 4422 | content that does not hash to its hash, or a `prev` that is not the witnessed head |
| `candidate_present` | no | | `admit` while another candidate is admitted |
| `internal` | yes | 1011 | the service failed |

Normal closes use 1000. There is no error for "paused": a staff file request while sharing is
paused is answered with a `files.*.result` whose `status` is `paused`, not with an error. (Earlier
drafts listed a `paused` error code; nothing sends it, and the app refuses it.)

## 7. Messages

Types used below: **id** is `[A-Za-z0-9_-]{1,64}`. **time** is UTC with milliseconds exactly as
JavaScript's `toISOString` writes it, `YYYY-MM-DDTHH:mm:ss.sssZ` (Python:
`dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"` on a UTC datetime). **hex64**
is 64 lower-case hex characters. **participant** is `{ id, role, displayName }` with `role` one of
`candidate`, `interviewer`, `observer`. **path** is workspace-relative with `/` separators, 1 to 1024
units, no empty, `.`, `..` or `.git` segment, no leading `/`, no `\`, no NUL, no drive letter.

### 7.1 Any connection, both ways

| Type | Direction | Body |
| --- | --- | --- |
| `hello` | client to service | `protocol: 1`, `role`, `token`, `client: { name, version }` |
| `welcome` | service to client | `interviewId`, `participantId`, `role`, `state`, `roster`, `serverTime`, `heartbeatSeconds`, `witness`, `consentHash` |
| `ping` | service to client | `serverTime` |
| `pong` | client to service | `serverTime` (echoed), `clientTime` |
| `error` | either | see [6.8](#68-errors-and-close-codes) |
| `roster` | service to client | `version` (integer from 1, up by one per change), `participants`: list of participant plus `connected: boolean` |
| `state` | service to client | `state`, `since` (time), `pausedSince` (time or null) |
| `room.ended` | service to client | `reason` (`interviewer_ended`, `candidate_left`, `expired`, `service_ended`), `by` (participant or null), `endedAt` |
| `certificate` | service to client | `certificate` ([14.2](#142-certificate)) |

`welcome.roster` for a candidate still in the waiting room has its `version` and an empty
`participants` list: a waiting candidate learns no names. From admission on, `welcome` carries the
full roster. The service sends `roster` messages to the candidate only from consent on; before
that the consent descriptor carries the roster.

`welcome.witness` is null for staff. For the candidate it is `{ session, nextSeq, headHash,
receiptHead, broken }`: `session` is the bound Fledge session id or null before consent; `broken` is
true once witnessing has stopped. `welcome.consentHash` is the hash the candidate consented to, or
null.

### 7.2 Candidate to service

| Type | Body | Notes |
| --- | --- | --- |
| `hello`, `pong`, `error` | as 7.1 | |
| `roster.ack` | `version` | the app has shown this roster and recorded the changes |
| `consent.give` | `descriptorHash` (hex64), `session` (the Fledge session id, 1 to 128) | binds the room to this session; its seq 0 is the first event sent |
| `consent.decline` | `reason` (string or null) | ends the room |
| `events` | `events`: 1 to 256 `FledgeEvent`s in seq order | content; see [13](#13-witnessing) |
| `digests` | `digests`: 1 to 256 of `{ seq, prev, hash }` | while paused only |
| `receipts.request` | `fromSeq` | resend stored receipts from this seq |
| `share.pause` | `{}` | |
| `share.resume` | `{}` | |
| `leave` | `reason` (string or null) | from the waiting room: leaves it, and the token stops working. Once admitted (consented or not): ends the room with `candidate_left` |
| `session.final` | `headSeq`, `headHash` | the log is complete; certify |
| `files.list.result` | `requestId`, `status` (`ok`, `paused`, `disabled`), `entries`: up to 20,000 of `{ path, size }`, `truncated` | |
| `files.read.result` | `requestId`, `path`, `status` (`ok`, `not_found`, `not_shared`, `secret`, `too_large`, `binary`, `paused`, `disabled`), `size` (bytes or null), `content` (text or null) | |

### 7.3 Service to candidate

These 15 types are everything the candidate app accepts.

| Type | Body | What the app does |
| --- | --- | --- |
| `welcome` | as 7.1 | resumes ([6.5](#65-reconnecting-and-resuming)) |
| `ping` | as 7.1 | answers `pong` |
| `error` | as 6.8 | shows it; closes if fatal |
| `roster` | as 7.1 | from consent on: shows it, records `room.participant` events, answers `roster.ack` |
| `state` | as 7.1 | shows it |
| `admission` | `status` (`waiting`, `admitted`, `denied`), `reason` | shows it |
| `consent.request` | `descriptor` ([8.1](#81-the-consent-descriptor)), `descriptorHash` | shows the descriptor; asks the candidate |
| `receipts` | `receipts`: 1 to 256 receipts | stores them with the session |
| `question` | `messageId`, `from` (participant), `text`, `sentAt` | shows it; records `room.question` |
| `snippet` | `messageId`, `from`, `text`, `language` (`[a-z0-9+#-]{1,32}` or null), `sentAt` | shows it with a copy button; records `room.snippet`; never applies it |
| `timer` | `messageId`, `from`, `endsAt` (time or null to clear), `sentAt` | shows a countdown; records `room.timer`. Reaching zero does nothing by itself |
| `files.list` | `requestId`, `by` (participant) | answers `files.list.result`; records `room.file_viewed` |
| `files.read` | `requestId`, `by`, `path` | answers `files.read.result`; records `room.file_viewed` |
| `room.ended` | as 7.1 | records `room.ended` and `session.end`, sends them, then `session.final` |
| `certificate` | as 7.1 | stores it with the session |

The service relays `question`, `snippet`, `timer`, `files.list` and `files.read` from an interviewer's
`question.drop`, `snippet.drop`, `timer.set`, `files.list.get` and `files.read.get`, filling in
`messageId` or `requestId`, `from` or `by`, and `sentAt`. Times are the service's clock.

### 7.4 Staff to service

| Type | Body | Who |
| --- | --- | --- |
| `hello`, `pong` | as 7.1 | interviewers and observers |
| `admit` | `participantId` | interviewer |
| `deny` | `participantId`, `reason` | interviewer |
| `question.drop` | `text` | interviewer |
| `snippet.drop` | `text`, `language` | interviewer |
| `timer.set` | `endsAt` (time or null) | interviewer |
| `room.end` | `{}` | interviewer |
| `files.list.get` | `{}` | interviewer |
| `files.read.get` | `path` | interviewer |

Observers may send only `hello` and `pong`; anything else is `forbidden`.

### 7.5 Service to staff

`welcome`, `ping`, `error`, `roster`, `state`, `timer`, `room.ended`, `certificate` as above, and:

| Type | Body | Notes |
| --- | --- | --- |
| `waiting` | `entries`: list of `{ participantId, displayName, joinedAt }` | interviewers only |
| `consent.status` | `status` (`pending`, `given`, `declined`), `descriptorHash` | |
| `feed` | `events` (1 to 256, seq order), `receipts` (0 to 256) | the shared log |
| `feed.paused` | `pausedSince`, `eventsWhilePaused`, `lastEventAt` | at most every 10 seconds while paused |
| `files.list.result`, `files.read.result` | as 7.2 | only to the interviewer who asked |

## 8. Consent

### 8.1 The consent descriptor

The service sends it in `consent.request`. The app shows every field. The app refuses a descriptor
with a field it does not know (it could not show it), and one its own event sanitising (secret
redaction, 16 KB text cut, path scrubbing) would change, because the descriptor is recorded in the
log and its hash must still match. `checkDescriptorSanitizing` in
[`sanitizing.ts`](../packages/core/src/room/sanitizing.ts) makes that check;
`hygiene.json` in the vectors has the redaction cases and descriptors that pass and fail it, so
the service can refuse such an interview when staff create it. Path scrubbing depends on the
candidate's machine, so only the app can check that part.

The app also refuses a descriptor whose `interviewId` is not the one it joined, which does not list
it as the candidate, or whose `service.origin` is not the service it joined through. Descriptors
always carry `https://` origins; a development service reached over plain `http://` on a loopback
host describes itself as `https://` with the same host and port, and the app accepts that pairing.

| Field | Type | Meaning |
| --- | --- | --- |
| `v` | `1` | |
| `kind` | `"fledge.consent"` | |
| `interviewId` | id | |
| `service` | `{ name (1-100), origin ("https://host"), witnessKeyIds (1-8 key ids) }` | who relays and witnesses, and with which keys |
| `company` | `{ name (1-200), verification }` | `name` is what the company typed when it signed up; `verification` is what the service says it checked about who the company is ([8.4](#84-who-is-asking-company-verification)) |
| `participants` | 1 to 50 participants | everyone in the room now, the candidate included |
| `shared` | `{ events: true, workspaceFiles: boolean }` | the event log always; workspace files only if true. Terminal bytes and the screen have no switch: never |
| `retentionDays` | integer 1 to 3650 | how long the company keeps what was shared after the end |
| `task` | `{ title (1-200), summary (string up to 4000 or null), timeLimitMinutes (1-1440 or null) }` | |
| `agentPolicy` | `{ summary (1-1000), allowed (list of up to 32 agent names, or null for any) }` | |
| `issuedAt` | time | |

### 8.2 The hash and the exchange

`descriptorHash = sha256hex(utf8(canonicalJson(descriptor)))`, with canonical JSON as in
[12](#12-canonical-json-and-hashes). `consent.json` has two worked descriptors.

1. Service: `consent.request { descriptor, descriptorHash }`.
2. App: parses the descriptor strictly, recomputes the hash, refuses if it differs, shows it.
3. Candidate agrees. The app starts a Fledge session: seq 0 `session.start`, seq 1 `room.joined`
   with `consentHash` and the full descriptor ([11](#11-room-events-in-the-candidates-log)).
4. App: `consent.give { descriptorHash, session }`, then `events` from seq 0.
5. Service: checks the hash is the current descriptor's (else `consent_mismatch` and a new
   `consent.request`), binds the session id, and moves to `live`.

If the candidate declines, the app sends `consent.decline` and nothing else; the room ends. An
admitted candidate who sends `leave` before consenting ends the room too. Either way there is no
certificate, because nothing was witnessed.

**The roster before consent.** The descriptor lists everyone in the room. When someone joins or
leaves before the candidate consents, the service issues a new descriptor (new `participants`, new
`issuedAt`, so a new hash) and sends a new `consent.request`. Consent to an older hash gets
`consent_mismatch` and the current `consent.request` again. The app shows only the newest
descriptor, and refuses locally a consent the user gave to one it has replaced.

**Consenting acknowledges that roster.** The service treats `consent.give` as the candidate's
acknowledgement of the roster version the descriptor listed, so everyone in it may receive content
at once. Right after accepting the consent the service sends `state { live }` and the current
`roster`; the app acknowledges that roster, and every later one ([8.3](#83-roster-changes)).

**If the consent was lost.** If the app consented but its `consent.give` never reached the service
(the connection dropped), the next `welcome` has `witness.session` null. The app sends
`consent.give` again and streams from seq 0. If the service has issued a newer descriptor
meanwhile, the app ends that unbound session locally (nothing in it was witnessed), shows the new
descriptor, and a new consent starts a new session.

### 8.3 Roster changes

After consent, whenever the roster changes the service sends `roster` (with a new `version`) to the
candidate, and it also sends the current roster right after consent and after every reconnect. The
app answers every one with `roster.ack { version }`, even when nobody joined or left (a version also
changes when someone's `connected` flag does). It compares the participants with the last roster it
acknowledged (at first, the descriptor's), shows any change prominently, and records one
`room.participant` event per person who joined or left before it sends the acknowledgement. The service must not send `feed`, file
results or certificates to a participant until the candidate has acknowledged a roster version that
includes them. While the candidate is offline, new participants wait. Consent is not asked again;
the candidate can pause or leave.

### 8.4 Who is asking: company verification

Anyone can sign up to a rooms service as "Acme Robotics Ltd". So the descriptor also carries what
the service says it checked about the company, in `company.verification`. It is required, and the
app's parser is strict: any shape but these two is refused like any other bad descriptor.

```
verification:
  | { status: "unverified" }
  | { status: "verified", method: "dns" | "manual", domain: string | null, verifiedAt: time }
```

| Field | Rule |
| --- | --- |
| `status` | `unverified` (no other member) or `verified` |
| `method` | `dns` or `manual`; required when verified |
| `domain` | a DNS hostname: lower-case ASCII (an internationalised name in its punycode `xn--` form), at most 253 characters, at least two labels, each 1 to 63 of `a-z 0-9 -` and neither starting nor ending with `-`, a last label that is not all digits (no IP addresses), no trailing dot. Never null for `dns`; null for `manual` when the operator checked no domain |
| `verifiedAt` | time, as everywhere in this protocol ([7](#7-messages)) |

No other member is allowed in `company` or in `verification`. `consent.json` has a descriptor for
each kind and a `rejected` list of shapes a parser must refuse.

**What each one means, and does not.**

- `dns`: the company showed it controlled `domain` at `verifiedAt`, by publishing a DNS TXT
  record the service asked for. It does not show that `name` is that company's legal name, that the
  person running the interview works there now, or that the domain still belongs to them.
- `manual`: the service's operator says they checked the company by hand at `verifiedAt`
  (and `domain`, when given, is the domain they checked). How they checked is not in the protocol.
- `unverified`: nobody checked. `name` is only what the company typed. That is normal for many
  small companies and says nothing bad about them.

**Who is making the statement.** The rooms service, and nobody else: it is worth exactly as much
as the candidate's trust in that service. For a service whose keys are pinned in the app
([15.3](#153-pinning)), it is the statement of a service Fledge ships with. For a service this copy
of Fledge does not know, it is that unknown service's claim, and the app shows it as such: Fledge
itself never vouches for a company.

**It is bound into the record.** `verification` is inside the descriptor, so it is covered by
`descriptorHash`, recorded in `room.joined` (as part of `consent`), and named by the certificate's
`consentHash`. A service cannot later claim it said something else, and a candidate cannot edit
what they were shown. If the statement changes before the candidate consents, that is a new
descriptor and a new consent request, shown to the candidate like a roster change.

**Before admission** nothing changes: a waiting candidate still learns only `preview.companyName`.
The statement arrives with the descriptor, after admission.

**Logs recorded before this field existed** have a `room.joined` whose `consent.company` has no
`verification`. They still verify: the consent hash covers exactly what was recorded, and
verifiers parse a recorded descriptor with `verification` optional (`RecordedConsentDescriptor`).
The app shows such a log's company as "verification not recorded", never as unverified, and never
rewrites old events. A service must always send the field.

## 9. What is shared

### 9.1 Events

The recorded `FledgeEvent`s, in seq order, exactly as stored: secrets already redacted, every text
field cut at 16 KB, paths already scrubbed, all before hashing (see [privacy.md](privacy.md)).

### 9.2 Workspace files

Only on an interviewer's request, only while live, and only when the descriptor has
`workspaceFiles: true`. The rules mirror the app's workspace copies:

- **Which files:** those git would track: `git ls-files --cached --others --exclude-standard`,
  minus any path with a `.git` or `node_modules` segment, minus files whose names mark them as
  secrets (`.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `id_rsa*`,
  `id_ed25519*`, `credentials*`, `secrets.*`; the name decides, case-insensitive). Secret files are
  left out of the list altogether.
- **Path checks:** a secret-named path is answered `secret`. Otherwise the path must be
  workspace-relative ([7](#7-messages)), resolve inside the workspace with symlinks followed, and
  be in the list above, else `not_shared`. A listed file that is gone from disk is `not_found`.
- **Outside a live room** (before consent, after the end) the app answers `disabled` with nothing,
  and records nothing because there is no open session to record in. While paused it answers
  `paused` (the service normally answers that itself).
- **Size:** over 1 MiB on disk: `too_large`, no content.
- **Binary:** a NUL byte in the first 8,000 bytes: `binary`, no content.
- **Content:** decoded as UTF-8 (invalid bytes become U+FFFD), then passed through the same secret
  redaction as event text. Not cut, not hashed, not witnessed.
- Each request, whatever the answer, is recorded as a `room.file_viewed` event, so the candidate's
  log shows who looked at what and when.

### 9.3 Never

Raw terminal bytes, the terminal screen, the app's screen, keystrokes, the clipboard, anything
outside the workspace, and interviewer notes in the other direction.

## 10. Pausing

The candidate can pause the live view at any time while live.

**What pause does:**

1. The app records `room.paused` and sends it as an ordinary event, then sends `share.pause`.
2. While paused, for each new event the app sends only a digest `{ seq, prev, hash }` within
   5 seconds of recording it. The service witnesses the digest at once and issues a receipt with
   `mode: "digest"`. So the time each event existed is still witnessed, and the witnessed level is
   kept.
3. Staff get no event content and no file access. They get `feed.paused` at most every 10 seconds.
4. On resume the app sends `share.resume`, then the content of every paused event (the backlog) as
   `events`, then records and sends `room.resumed` with `pausedMs` and `eventsWhilePaused`. The
   service checks each backlog event hashes to the digest it witnessed (a difference is a fork),
   then forwards the backlog to staff.
5. If the room ends while paused, the app still sends the backlog before `session.final`.
6. **The backlog stays owed until the service has it.** Sending it settles nothing: the connection
   can drop with the backlog (or `share.resume`) still on its way, and `welcome.witness.nextSeq` is
   already past those events, so resending from `nextSeq` would skip them. The app keeps every seq
   it sent only as a digest as owed until a `receipts` message whose `re` is the id of the `events`
   message carrying its content includes that seq ([13.3](#133-receipts-in-answer)). After every
   reconnect it sends the content of everything still owed again, once sharing is on or the room
   has ended, and it sends `session.final` only when nothing is owed. Sending content twice is
   harmless: the service answers it with the stored receipt (13.1 step 5). `welcome` does not say
   which digest-only events still lack content; the app's own record decides.

**When a pause ends.** The certificate's pause times are the service's clock: a pause starts when
the service receives `share.pause` and ends when it receives `share.resume`. If `share.resume` is
lost with a connection, the app sends it again after reconnecting, so the certificate shows the
pause ending at the reconnect. That is correct as specified: the service cannot know an earlier
time. The candidate's own moment of resuming is in the log, as `room.resumed` (its `ts` and
`pausedMs`, the candidate's clock).

**Pause is not off the record.** Everything recorded during a pause stays in the log, reaches the
service on resume or at the end, and is in the report. The candidate is told this before pausing.

**What staff can learn during a pause:** that sharing is paused and since when; how many events have
been recorded since, and when the latest was (from `feed.paused`); and roster changes. A service
operator can also see each digest's seq, hash and arrival time.

**What they cannot learn during a pause:** any event's type, content, size, file names, commands or
output, and no workspace file. A hash reveals nothing useful about content that is not already
known, and every digest has the same size.

The certificate lists each pause with its start, end and the number of events in it, and the trust
assessment mentions it.

## 11. Room events in the candidate's log

The app records what happened in the room as events in the candidate's own hash-chained log, so
the report timeline shows "interviewer asked a question at 12:40". They use the new source `room`
and these types. Scoring ignores every `room.*` type: they never count as activity, never close a
change set and never anchor a key moment.

| Type | `data` | Written when |
| --- | --- | --- |
| `room.joined` | `{ interviewId, service, participantId, consentHash, consent }` (`consent` is the whole descriptor) | right after `session.start`, when the candidate consented |
| `room.participant` | `{ change: "joined" \| "left", participant, rosterVersion }` | per roster change, before `roster.ack` |
| `room.question` | `{ messageId, from, text }` | a question arrived |
| `room.snippet` | `{ messageId, from, text, language }` | a snippet arrived (not applied) |
| `room.timer` | `{ messageId, from, endsAt }` | the timer was set or cleared |
| `room.paused` | `{}` | the candidate paused |
| `room.resumed` | `{ pausedMs, eventsWhilePaused }` | the candidate resumed |
| `room.file_viewed` | `{ view: "tree" \| "file", path, by, status }` | an interviewer listed files or opened one |
| `room.ended` | `{ reason, by }` | the room ended |

`from` and `by` are participants. These events pass through the same sanitising as every event.
Their times are the candidate's clock; the receipts carry the service's.

A room session is a fresh Fledge session started at consent and ended with the room
(`session.end` with `reason: "room_ended"`), so seq 0 is the first thing the service witnesses.

## 12. Canonical JSON and hashes

Every hash in Fledge is SHA-256 over the UTF-8 bytes of **canonical JSON**, written as lower-case
hex. Canonical JSON is exactly what `canonicalJson` in
[`canonicalJson.ts`](../packages/core/src/canonicalJson.ts) produces, which is
JavaScript's `JSON.stringify` with sorted keys and no whitespace. In full:

**Values.** `null`, `true`, `false` as those words. Arrays as `[` items joined by `,` `]`, in their
original order. Objects as `{` members joined by `,` `}`, each member `"key":value`. No whitespace
anywhere. (`undefined` members, which only JavaScript has, are dropped.)

**Key order.** Members are sorted by key, comparing keys as sequences of **UTF-16 code units**,
shorter first when one is a prefix of the other. This is not code point order: the emoji U+1F600
(code units D83D DE00) sorts before the private-use character U+E000, though its code point is higher. Python: `sorted(keys, key=lambda k: k.encode("utf-16-be",
"surrogatepass"))`. Sorting applies at every depth.

**Strings** (keys and values alike) are written in double quotes. Escape exactly these, and nothing
else:

| Character | Written |
| --- | --- |
| `"` | `\"` |
| `\` | `\\` |
| U+0008, U+0009, U+000A, U+000C, U+000D | `\b`, `\t`, `\n`, `\f`, `\r` |
| other U+0000 to U+001F | `\u00XX`, lower-case hex |
| a lone surrogate, U+D800 to U+DFFF not part of a pair | `\uXXXX`, lower-case hex |

Everything else, including `/`, U+007F, U+2028, U+2029 and all non-ASCII text, is written as itself
in UTF-8. Python's `json.dumps(s, ensure_ascii=False)` matches except for lone surrogates, so use a
small encoder of your own.

**Numbers** are first converted to an IEEE 754 double (so `9007199254740993` becomes
`9007199254740992`), then written as ECMAScript's `Number::toString` does. `-0` is written `0`.
`NaN` and infinities cannot occur (the parser rejects them). The rule: let `s` be the shortest
decimal digit string that round-trips to the double (Python's `repr` gives it), with `k` digits and
decimal exponent `n` such that the value is `s × 10^(n−k)`. Then:

| Condition | Written | Example |
| --- | --- | --- |
| `k ≤ n ≤ 21` | `s` followed by `n − k` zeros | `100`, `1e20` → `100000000000000000000` |
| `0 < n ≤ 21` | first `n` digits, `.`, the rest | `1.5`, `4.35` |
| `−6 < n ≤ 0` | `0.`, then `−n` zeros, then `s` | `0.0000015` |
| otherwise | `s[0]`, then `.` and `s[1:]` if `k > 1`, then `e`, the sign `+` or `-`, and `abs(n − 1)` | `1e+21`, `1e-7`, `1.7976931348623157e+308` |

A sign `-` goes first for negative numbers. A Python sketch (the vectors decide):

```python
from decimal import Decimal

def js_number(x: float) -> str:
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    t = Decimal(repr(abs(x))).as_tuple()
    digits = "".join(map(str, t.digits)).rstrip("0")
    exp = t.exponent + (len(t.digits) - len(digits))
    k = len(digits)
    n = exp + k
    if k <= n <= 21:
        out = digits + "0" * (n - k)
    elif 0 < n <= 21:
        out = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        out = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        out = digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("+" if e >= 0 else "-") + str(abs(e))
    return sign + out
```

Remember `bool` is a subclass of `int` in Python: test for booleans before numbers, and convert every
`int` with `float()` first.

**What each hash covers:**

| Hash | Input |
| --- | --- |
| event `hash` | canonical JSON of the event's nine fields `v`, `session`, `seq`, `ts`, `source`, `type`, `provider`, `data`, `prev`. Not `hash` itself; nothing else |
| consent `descriptorHash` | canonical JSON of the whole descriptor |
| receipt hash (`prevReceipt`, `receiptHead`) | the receipt's signed bytes ([14.3](#143-the-signed-bytes)) |

An event's `prev` is the previous event's `hash`, null for seq 0. `event-chain.json` has a 13-event
interview with every hash input and hash.

## 13. Witnessing

The TypeScript reference is `WitnessLedger` in
[`ledger.ts`](../packages/core/src/room/ledger.ts). The service keeps, per interview, one ledger:
an append-only list of receipts, one per seq from 0. Only one process may write an interview's
ledger at a time.

### 13.1 An event arrives (`events`)

For each event, in order. `now` is the service's clock when the frame arrived.

1. Witnessing already stopped: answer `witness_broken` (fatal).
2. `event.session` is not the bound session: `wrong_session`; nothing recorded.
3. `event.seq > nextSeq`: `seq_gap` with `seq: nextSeq`; nothing recorded.
4. Recompute the event's hash ([12](#12-canonical-json-and-hashes)). Not equal to `event.hash`:
   **stop witnessing**, reason `chain_broken`.
5. `event.seq < nextSeq` (seen before):
   - stored `eventHash` differs from `event.hash`: **stop witnessing**, reason `fork`;
   - stored receipt was a digest whose content had not arrived: mark its content seen; answer with
     the stored receipt;
   - otherwise a resend: answer with the stored receipt, byte for byte the same.
6. `event.seq == nextSeq`: `event.prev` must equal the hash of seq `nextSeq - 1` (null for seq 0),
   else **stop witnessing**, reason `chain_broken`. Then issue a receipt with `mode: "full"`,
   `receivedAt: now` and the current clock offset, and append it.

"Stop witnessing" means: answer `fork` or `chain_broken` (fatal), refuse everything after, and
issue a certificate with `status: "broken"` when the room ends.

### 13.2 A digest arrives (`digests`)

1. Witnessing stopped: `witness_broken`.
2. `seq > nextSeq`: `seq_gap`.
3. `seq < nextSeq`: same hash, answer with the stored receipt; different hash, **stop**, `fork`.
4. `seq == nextSeq`: `prev` must be the head hash, else **stop**, `chain_broken`. Issue a receipt
   with `mode: "digest"`. The content follows on resume and is checked by 13.1 step 5.

The service accepts digests only while paused (a digest while live gets a non-fatal `forbidden`
and is not witnessed). Once the room has ended, the app sends everything as content. A digest the
service accepted is witnessed exactly like an event.

### 13.3 Receipts in answer

The service answers every `events` or `digests` message with one `receipts` message holding the
receipt for each item, new or stored, in order, with `re` set to the `id` of the message it answers
(when it stops part way with an error, the `receipts` for the items before it, with the same `re`).
Answers to `receipts.request` carry `re` too. The app relies on `re` to know that content it owed
has arrived ([10](#10-pausing), item 6). A receipt is final: it never changes and is never
issued twice with different content for the same seq.

### 13.4 Gaps

The service never witnesses seq `n + 1` before seq `n`, so its receipts have no holes. If the
candidate never delivers some events, the witness ends at the last contiguous seq and the events
after it are **unwitnessed**. Trust assessment treats unwitnessed work as self-recorded
([17](#17-trust-levels)).

### 13.5 Late events and clocks

The service's `receivedAt` is the only trusted time. The event's `ts` is the candidate's clock.
Each receipt carries `clockOffsetMs`, the service's estimate of candidate clock minus service clock
when the event arrived ([6.4](#64-heartbeats-and-clocks)).

An event is **late** when

```
lateMs = receivedAt − (ts − clockOffsetMs) > 30,000 ms
```

(times parsed as RFC 3339 to milliseconds). An event whose `ts` cannot be parsed counts as late. An
event with `lateMs < −30,000` (stamped after the service already had it) is not late but marks a
clock problem. Events recorded while the candidate was offline arrive late. Digests are sent at
once, so paused events are not late. Late events do not break the witness; they are reported as a
caveat.

Clock disagreement alone breaks nothing: the offset is measured and applied. An offset over
2 minutes is reported as a caveat, and the report keeps showing the candidate's times.

### 13.6 The end and the grace period

When the room ends, the service sends `room.ended`. The candidate's app records `room.ended` and
`session.end`, sends them (and any paused backlog), and sends `session.final { headSeq, headHash }`.
The service certifies when `session.final` arrives and matches its head, or 10 minutes after the
end, whichever is first. After certifying it witnesses nothing more for this interview. Events the
candidate sends after that are refused with `room_ended`.

## 14. Receipts and certificates

### 14.1 Receipt

One per event, signed by the service. Every field is required.

| Field | Type | Meaning |
| --- | --- | --- |
| `v` | `1` | |
| `kind` | `"fledge.witness.receipt"` | separates receipts from certificates when signing |
| `interviewId` | id | |
| `session` | string 1 to 128 | the Fledge session id |
| `seq` | integer ≥ 0 | |
| `eventHash` | hex64 | the event's `hash` |
| `prev` | hex64 or null | the event's `prev` as received |
| `mode` | `"full"` or `"digest"` | whether the service had the content when it first witnessed this seq |
| `receivedAt` | time | when the service first received this seq, its clock |
| `clockOffsetMs` | integer | candidate clock minus service clock, ms |
| `prevReceipt` | hex64 or null | receipt hash of the receipt for `seq − 1`; null for seq 0 |
| `keyId` | 16 lower-case hex | the signing key |
| `sig` | base64url, 86 characters | Ed25519 signature of the signed bytes |

The `prevReceipt` chain means a receipt cannot be dropped, replaced with one from another run, or
moved, without the next receipt's link breaking.

### 14.2 Certificate

One per interview, signed at the end.

| Field | Type | Meaning |
| --- | --- | --- |
| `v`, `kind` | `1`, `"fledge.witness.certificate"` | |
| `interviewId`, `session` | | as in receipts |
| `service` | string | the service's name, as in the descriptor |
| `environment` | `"candidate-machine"` or `"hosted"` | v1 always `candidate-machine`; `hosted` is reserved |
| `status` | `"complete"` or `"broken"` | |
| `broken` | null, or `{ reason: "fork" \| "chain_broken", seq, detail }` | why witnessing stopped |
| `consentHash` | hex64 | the descriptor hash the candidate consented to |
| `consentedAt`, `liveAt` | time | |
| `endedAt` | time | |
| `endReason` | `interviewer_ended`, `candidate_left`, `expired`, `service_ended` | |
| `eventCount` | integer | receipts issued: seqs 0 to `eventCount − 1` |
| `headSeq`, `headHash` | integer and hex64, or both null | the last witnessed event |
| `receiptHead` | hex64 or null | receipt hash of the last receipt |
| `digestOnly` | list of `[from, to]` inclusive seq ranges | seqs whose content the service never received |
| `pauses` | list of `{ startedAt, endedAt (or null), eventsWhilePaused }` | service clock |
| `disconnects` | list of `{ startedAt, endedAt (or null) }` | when the candidate's connection was gone |
| `participants` | list of `{ id, role, displayName, joinedAt, leftAt (or null) }` | everyone ever admitted |
| `issuedAt` | time | |
| `keyId`, `sig` | | as in receipts |

### 14.3 The signed bytes

For a receipt or a certificate: remove the `sig` member, write the rest as canonical JSON
([12](#12-canonical-json-and-hashes)), and take its UTF-8 bytes. Those bytes are what Ed25519
(RFC 8032, pure Ed25519, no pre-hash, no context) signs. The `kind` field keeps a receipt from ever
being read as a certificate. The 64-byte signature is written as base64url (RFC 4648 section 5)
without `=` padding. A receipt's hash is `sha256hex` of the same bytes.

Example, receipt for seq 1 in `witness.json` (signed bytes, one line):

```
{"clockOffsetMs":0,"eventHash":"68d468bc…3d5b","interviewId":"iv_7Hq2KxP9","keyId":"b7c4de6bb5f2e7e1","kind":"fledge.witness.receipt","mode":"full","prev":"6d025baf…1542","prevReceipt":"42af67b7…e621","receivedAt":"2026-11-02T09:00:20.400Z","seq":1,"session":"0f8e5a52-6a3c-4c1e-9d7e-2b7c1d9e4a10","v":1}
```

Ed25519 signatures are deterministic, so the vectors' signatures are exact: an implementation that
signs the same bytes with the same test key must produce the same `sig`.

### 14.4 The bundle's witness section

A report bundle (`GET /api/sessions/:id/bundle`) gains an optional member:

```json
"witness": { "format": "fledge.witness", "v": 1, "receipts": [ ... ], "certificate": { ... } }
```

`receipts` in seq order; `certificate` or null if the app never got one. The consent descriptor is
not repeated: it is in the log, in `room.joined`. A bundle without `witness` is self-recorded. A
malformed `witness` does not make the bundle unreadable; it makes it self-recorded.

## 15. Keys

### 15.1 Key ids

A key id is the first 16 lower-case hex characters of sha256 of the raw 32-byte Ed25519 public key.
A verifier recomputes it and ignores any key whose stated id does not match.

### 15.2 Publishing

The service publishes its keys at `https://<service host>/.well-known/fledge-witness-keys.json`:

```json
{
  "format": "fledge.witness-keys",
  "v": 1,
  "service": "Fledge Rooms",
  "keys": [
    { "keyId": "…", "alg": "Ed25519", "publicKey": "<base64url, 43 chars>",
      "notBefore": "2027-01-01T00:00:00.000Z", "notAfter": null, "status": "active" }
  ]
}
```

`status` is `active`, `retired` (still verifies what it signed inside its window) or `revoked`
(trust nothing it ever signed). A key may vouch for something dated `at` (`receivedAt` for a
receipt, `issuedAt` for a certificate) when it is not revoked, `notBefore ≤ at`, and `notAfter` is
null or `at ≤ notAfter`. These times compare correctly as strings because of their fixed format.

### 15.3 Pinning

Verifiers never trust a key because a bundle or a page offers it. The Fledge app ships with the
service's public keys pinned in its release (`PINNED_WITNESS_KEYS`; empty until a production
service exists). A verifier passes its own trusted key list to `verifyWitness`. The consent
descriptor names the key ids the service will use, so the app warns before consent when it does
not have them pinned.

**A service the app does not know.** A user can point their copy of Fledge at another service (a
company's own, a development one). When they join through it, the app fetches that service's
published keys from `/.well-known/fledge-witness-keys.json` and keeps them with the session. Those
keys check the signatures, but they prove only that whoever runs that service signed: anyone can
run one, the candidate included. So a log they verify gets its own trust level,
`witnessed-unknown-service`, never `witnessed` ([17](#17-trust-levels)). A copy of Fledge that
never joined through that service has no keys for it, and the log is self-recorded there.

### 15.4 Rotation and revocation

- A new key is published at least 30 days before it signs anything, and shipped in an app release
  before then.
- Rotation: set the old key's `notAfter` and `status: "retired"`; start signing with the new one.
  Receipts within one session may use different keys; each names its own.
- Revocation (a key leaked): set `status: "revoked"` in the published file and in the next app
  release. Everything that key signed stops verifying, past sessions included, because a thief can
  backdate. Those sessions fall back to self-recorded.
- Private keys live in a KMS or HSM, never in source control. The test keys in
  `test-keys.json` are public and must never be trusted outside tests.

## 16. Verifying a witnessed log

`verifyWitness(events, witness, trustedKeys)` in
[`witness.ts`](../packages/core/src/room/witness.ts). It runs these checks in this order and
reports the **first** failure as `{ code, seq, message }`. Implementations must keep the order so
the tamper vectors give the same code.

| Step | Check | Failure `code` (`seq`) |
| --- | --- | --- |
| 1 | the section matches the schema exactly (no unknown fields) | `malformed` (null) |
| 2 | `certificate` is not null | `no_certificate` (null) |
| 3 | certificate key known, valid at `issuedAt`, signature good | `unknown_key`, `key_not_valid`, `bad_signature` (null) |
| 4 | certificate `status` is `complete` | `witness_broken` (`broken.seq`) |
| 5 | for each receipt `i`, in order: key and signature at `receivedAt`; same `interviewId` and `session` as the certificate; `seq == i`; `prevReceipt` is the hash of receipt `i − 1` (null for 0) and `prev` is receipt `i − 1`'s `eventHash` (null for 0) | `unknown_key`, `key_not_valid`, `bad_signature` (receipt seq); `wrong_session` (receipt seq); `receipt_sequence` (`i`); `receipt_chain_broken` (`i`) |
| 6 | certificate `eventCount`, `headSeq`, `headHash`, `receiptHead` match the receipts | `certificate_mismatch` (null) |
| 7 | for each receipt `i`: log event `i` exists with `seq == i`; its `session` is the certificate's; its recomputed hash equals its `hash`; its `hash` and `prev` equal the receipt's | `event_missing`, `wrong_session`, `event_altered`, `event_mismatch` (`i`) |
| 8 | the first `room.joined` among the witnessed events has `consentHash` and `interviewId` equal to the certificate's, and its `consent` parses as a recorded descriptor (`company.verification` may be absent in an old log, [8.4](#84-who-is-asking-company-verification)) whose hash is `consentHash` | `consent_mismatch` (that event's seq, or null) |

When all pass, the result also lists late events, events stamped ahead of the witness, the largest
clock offset, and the unwitnessed seqs after the head. `tamper.json` has a case for every code.

## 17. Trust levels

`assessTrust({ events, witness, trustedKeys })` in [`trust.ts`](../packages/core/src/room/trust.ts)
gives a level, the reasons, and caveats. It is computed by the app (free or paid) and by anyone
checking a bundle; the service does not need it.

| Level | When |
| --- | --- |
| `self-recorded` | no witness section; or the log fails its own tamper check; or verification fails; or any unwitnessed event is real work (anything but `session.end` and `room.*`) |
| `witnessed-unknown-service` | as `witnessed`, but the signing key is not pinned: it verified only with keys fetched from a service the user chose ([15.3](#153-pinning)). The reasons say which service, and that anyone can run one. Read it as self-recorded unless you know who runs that service |
| `witnessed` | verification passes with a pinned key and every work event was witnessed |
| `hosted` | verification passes and the certificate says `environment: "hosted"`. Nothing issues this in v1 |

It degrades honestly. A witnessed log still lists, as caveats: events that arrived late (with the
worst delay), pauses (count, total length, events recorded meanwhile), events whose content the
service never received, dropped connections, a clock offset over 2 minutes or events stamped ahead
of the witness, and closing events after the room ended.

**What `witnessed` means, in the words the report must use:** the service received each event when
the receipt says, and none has changed since. It does not mean the work was done as shown: the
events are still produced on the candidate's machine. A late event's content could have been
prepared before the service saw it.

## 18. Threats

**Join-code guessing.** 30 bits of code, short lifetimes, codes dead once a candidate is admitted,
one error for unknown, expired and used codes, per-IP and global rate limits ([5.5](#55-join-rate-limits)).
A successful guess lands in a waiting room an interviewer must open, and learns only the company
name. Interviewers should check the waiting candidate's name before admitting.

**Impersonating a company.** Anyone can sign up as "Acme Robotics Ltd" and invite a candidate to
an interview. With [8.4](#84-who-is-asking-company-verification), the candidate sees before
consenting whether the service checked anything: control of a domain (`dns`), or its operator's
word (`manual`), or nothing. Solved: a company cannot claim a domain it does not control, and
cannot change what the candidate was shown afterwards. Not solved: `name` stays the company's own
wording (a look-alike domain such as `acme-robotlcs.com` can be verified honestly), a verified
domain says nothing about the person running the interview, a lapsed or transferred domain keeps
its old verification until the service checks again, and a dishonest or compromised service can
state anything. That last is why the statement is only ever shown as the service's own, and as an
unknown service's claim when its keys are not pinned.

**A malicious interviewer.** Cannot run commands, write files or read outside the workspace on the
candidate's computer: no message does it, and the app refuses unknown and reserved types. Can read
workspace files only while live, only files git would track and not secret-named ones, and every
read is recorded in the candidate's log. Snippets are never applied; a snippet with a harmful
command can only do harm if the candidate runs it, so the app shows snippets as plain text with a
warning not to run what they do not understand. Cannot add hidden observers: the roster must be
acknowledged first. Can ask for too much (a long list of files): the rate limits and size limits
bound it. Can misuse what is shared: that is covered by the consent's retention terms, not by code.

**A malicious candidate.** Can fabricate work on their own machine: witnessing does not stop that,
and the report must not claim it does. Cannot change an event after the service received it, nor
the order, nor drop one, without verification failing. Cannot backdate: receipts carry the
service's time, and late events are flagged. Can stop sending (go "offline") and send later:
those events are flagged late. Can withhold events at the end: unwitnessed work makes the log
self-recorded. Can claim a different consent: the certificate's consent hash must match the log.
Can send garbage or floods: size, batch, in-flight and rate limits, and a fork or a bad hash ends
witnessing for good.

**A compromised relay or service.** It sees everything shared, by design; consent says so. It can
drop or delay messages (the app notices missing receipts and reconnects). It cannot alter events
undetected: the candidate keeps the original log and its hashes. It cannot sign receipts without
the private key; if it holds the key it can sign false receipts and certificates, which is why keys
live in a KMS, are pinned in the app, and can be revoked. It could leak content to people not in
the roster; the protocol cannot prevent that and the threat model says so. It cannot reach the
candidate's machine any more than an interviewer can.

**Replay.** Receipts and certificates name the interview and session and chain to each other, so
receipts from another interview or another run do not verify (`wrong_session`,
`receipt_chain_broken`). A replayed event is a resend: answered with the stored receipt, it changes
nothing. A replayed `hello` with a stolen token supersedes the real connection; tokens are long
random values sent only over TLS and stored hashed. A replayed join code after admission is dead.
Message ids are per connection, so a replayed staff message can at worst repeat a question, within
the rate limits.

**Network attackers.** TLS on every connection (HTTPS, WSS). The only exception is a service on
the candidate's own machine (`localhost`, `127.0.0.1`, `[::1]`) for development, where the traffic
never leaves it. The app checks the service's origin against the descriptor's `service.origin`.

## 19. Reserved for later

These message families are named so nobody reuses the names. They are not part of v1. A v1 app
refuses them (`reserved_type`) and a v1 service never sends them:

- `edit.*`, such as `edit.suggest`: suggested edits the candidate could accept.
- `editor.*`, such as `editor.control.grant` and `editor.control.revoke`: giving an interviewer
  control of the editor.
- `agent.*`, such as `agent.token.deliver`: a company-sponsored agent token.

Each will need its own consent and its own review against [rule 1](#2-rules-that-never-bend).

## 20. Open questions

For the service implementers and for the integration that comes next:

- **Staff sign-in and the staff API** (creating interviews, minting staff tokens, reopening a code,
  storing interviewer notes) are not specified here.
- **Retention and deletion.** The descriptor states `retentionDays`; how the service deletes, and
  whether the candidate can ask for early deletion, is not specified.
- **Key management.** Which KMS, who can sign, how the pinned key list reaches app releases.
- **Scale.** One writer per interview ledger is required; how the service routes connections to it
  is open.
- **Hosted.** What `environment: "hosted"` will require.
- **Company verification.** How often the service re-checks a DNS verification, what it does when
  the record disappears, and what an operator records for a manual check (a document, a call) are
  the service's policy, not specified here. Whether verification should also appear in the join
  preview (so a waiting candidate sees it) is open; today it does not, to keep a guessed code
  learning as little as possible.
- **Slow staff connections.** Whether the service buffers or drops `feed` for a slow browser
  (receipts and the certificate are unaffected either way).
- **Richer tasks.** The descriptor carries the task as text only: a title, a summary and a time
  limit. There is no way to give the candidate starter files or a repository, a checklist, a test
  command or longer instructions. The app therefore starts every interview in a new, empty git
  workspace holding only a `fledge.task.json` made from that text, and never fetches or runs
  anything from the company. Delivering starter code needs its own design: where it comes from, how
  it is hashed into consent, and how the app checks it is only files (no hooks, no scripts that run).
- **Resuming after the app restarts.** The app keeps the room token in memory only. If Fledge stops
  during an interview, the room connection is lost for good; the local session stays, and its
  report is self-recorded unless a certificate arrived before.
- **The app's room screens** (consent, waiting, pause, roster changes, questions and snippets) are
  not built yet; the local API they will use is in [api.md](api.md#live-interview-rooms).
