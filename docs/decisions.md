# Architecture Decision Records (ADRs)

## ADR-001: Native WebRTC P2P for 1:1 Media
- **Status:** Accepted
- **Context:** The MVP requires strictly 1:1 real-time audio/video communication with minimal infrastructure overhead.
- **Decision:** Use browser-native `RTCPeerConnection` with Perfect Negotiation (`GUEST` polite, `HOST` impolite) for direct peer-to-peer media.
- **Alternatives:** Self-hosted SFU (LiveKit), managed video SDK.
- **Consequences:** Low latency and simple stack for 2 participants; requires reachable STUN/TURN for restrictive NATs; scaling to group calls later requires swapping to an SFU.

## ADR-002: Socket.IO Signaling + REST Lifecycle Separation
- **Status:** Accepted
- **Context:** Real-time call setup needs low-latency offer/answer/ICE relay, while room creation, joins, leaves, host termination, and chat persistence benefit from deterministic HTTP status codes and idempotency.
- **Decision:** Use Express REST (`/api/v1/meetings/*`) for room/participant/chat mutations and Socket.IO (`auth.token` handshake) strictly for targeted WebRTC signaling and real-time room broadcasts (`chat:new`, `participant:*`, `meeting:ended`).
- **Consequences:** Clear separation of concerns; `POST /messages` commits to MongoDB before emitting `chat:new`; raw socket disconnects enter a bounded `RECONNECTING` grace window instead of immediately finalizing `LEFT`.

## ADR-003: MongoDB Mongoose Schemas & Atomic `activeParticipantIds` Capacity
- **Status:** Accepted
- **Context:** Local development runs standalone MongoDB 8.0 in Docker (which does not support multi-document transactions without a replica set), while max-2 participant capacity must be race-safe.
- **Decision:** Use Mongoose (`meetings`, `participants`, `chatMessages`) and enforce capacity atomically on the single `meetings` document using `findOneAndUpdate` with `$expr: { $lt: [{ $size: "$activeParticipantIds" }, 2] }`. Preserve meeting/participant/chat history without casual TTL deletion.
- **Consequences:** Works identically on standalone Docker MongoDB and MongoDB Atlas; prevents concurrent 3rd-participant races (`ROOM_FULL`).

## ADR-004: Server-Delivered STUN/TURN Configuration
- **Status:** Accepted
- **Context:** Public WebRTC connections fail behind symmetric NATs without TURN, while embedding long-lived TURN credentials in `NEXT_PUBLIC_*` exposes secrets in client bundles.
- **Decision:** Read `STUN_URLS` and `TURN_*` strictly in backend env config and return `iceServers` in `POST /api/v1/meetings/:roomId/join` responses; provide `infra/coturn/` template for self-hosted TURN.
- **Consequences:** No secrets in browser builds; easily upgraded to ephemeral HMAC TURN credentials when `use-auth-secret` is enabled on `coturn`.

## ADR-005: Room-Scoped Capabilities & Cross-Origin Bearer Sessions
- **Status:** Accepted
- **Context:** The assessment requires frictionless host-create / guest-invite-link flows without building a full user account system, across separate Cloudflare and Render origins where third-party cookies are unreliable.
- **Decision:** Issue high-entropy `hostToken` and `inviteToken` (stored only as peppered HMAC-SHA256 hashes), exchange them on `/join` for a `participantSessionToken` (`sessionTokenHash` stored hashed, sent via `Authorization: Bearer`) and a 5-minute HMAC-signed `socketToken`. Strip `?token=` from the browser URL via `history.replaceState` and set `Referrer-Policy: no-referrer` + Cloudflare `redactQueryString: true`.
- **Consequences:** Zero raw capabilities stored in MongoDB or URLs; documented as an MVP room-scoped identity model rather than full user auth.

## ADR-006: Cloudflare Workers (`vinext` + `cf`) + Render Web Service + Docker MongoDB
- **Status:** Accepted
- **Context:** The frontend is Next.js App Router, Socket.IO requires a long-running WebSocket server, and local DB should run reproducibly in Docker.
- **Decision:** Deploy `apps/web` to Cloudflare Workers using `vinext` and `cf` CLI (`cloudflare.config.ts` with Workers Logs/Traces and `redactQueryString`), deploy `apps/api` to a Render Web Service (`render.yaml`, `/api/v1/health`), and run `mongo:8.0` via `docker-compose.yml` locally (with Atlas or paid Render Private Service + Persistent Disk for production).
- **Consequences:** Clean separation of edge UI and stateful signaling; Render free-tier 15-minute spin-down must be accounted for during live demos.
