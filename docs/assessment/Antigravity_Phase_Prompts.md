# Antigravity Execution Prompts — One-to-One Video Assessment

Use these prompts in order. Begin with `/plan` for Phase 0. After reviewing the audit, use `/goal` for one implementation phase at a time. Do not run all prompts as one autonomous task.

## Global instruction — attach to every implementation goal

```text
Act as a senior full-stack engineer and instructor.

Read the One-to-One Real-Time Video Communication PRD before working.
Work ONLY on the currently approved phase.

Safety and scope rules:
- Inspect relevant files before editing.
- Preserve all existing working behavior.
- Do not rewrite the repository or replace the stack without approval.
- Do not install dependencies unless you explain why they are required and get approval.
- Do not change public API contracts without identifying the impact.
- Do not introduce features outside the assessment MVP.
- Never fake media, persistence, APIs, or test results.
- Keep secrets out of source control and browser bundles.
- Validate all REST and Socket.IO inputs and enforce authorization server-side.
- Keep WebRTC media separate from Socket.IO signaling.
- Do not claim a real-device or network test passed unless it was actually performed.

Before coding, report the implementation plan and files expected to change.
After coding:
1. Explain what changed and why.
2. List files changed.
3. Run relevant tests, lint, and typecheck where available.
4. Report exact commands and results.
5. Identify untested cases and remaining risks.
6. Update docs/phase-status.md and relevant README sections.
7. Stop. Do not start the next phase without my approval.
```

---

## Phase 0 — Repository audit (read-only)

**Command:** `/plan`

```text
Read the One-to-One Real-Time Video Communication PRD.

Perform a READ-ONLY audit of the current workspace.
Do not modify files, install packages, initialize a new app, or run destructive commands.

Inspect:
- Current frontend framework, routes, components, and state management.
- Current backend framework, server entry point, and API conventions.
- Existing database connection and schemas.
- Existing authentication/session approach.
- Existing Socket.IO/WebSocket/signaling code.
- Existing WebRTC or media-library code.
- Current environment variable handling and .gitignore.
- Tests, lint, typecheck, build scripts, CI/CD, and deployment config.

Compare actual repository evidence with every MVP requirement in the PRD.
Classify each as: already implemented, partially implemented, missing, or unknown.
Identify exact files and code paths. Do not infer from filenames alone.

Return:
1. Repository map.
2. Existing architecture diagram.
3. Requirement-to-code gap matrix.
4. Security and reliability risks.
5. Greenfield vs safe-extension recommendation.
6. Minimal file-change plan by phase.
7. Required environment/deployment prerequisites.

Wait for approval. No code changes.
```

## Phase 1 — Safe foundation

**Command:** `/goal`

```text
Implement Phase 1 only: Safe project foundation.

Use the approved Phase 0 findings. Reuse the current repository and conventions.
Only add missing baseline setup:
- Frontend/backend scripts as required by the existing structure (Next.js frontend configured for Cloudflare Workers via `vinext` and `cf` with current `compatibilityDate` and observability logs/traces in `cloudflare.config.ts`).
- TypeScript strictness consistent with the project.
- Express HTTP server and Socket.IO attachment if absent (structured for Render Web Service: listens on `PORT`, `/api/v1/health`).
- `docker-compose.yml` for local MongoDB (pinned major image tag, `127.0.0.1`-only port binding, named persistent volume, auth env vars, and healthcheck).
- MongoDB connection with safe startup/readiness handling if absent.
- Environment validation and .env.example (including local Docker MongoDB placeholders).
- Health/readiness endpoint.
- Lint, typecheck, and test scripts if absent.
- Basic error middleware and request ID handling.
- `docs/phase-status.md` initialized to track phase verification status.

Do not implement meeting routes, WebRTC, chat, or UI features in this phase.
Do not put private values or STUN/TURN credentials in NEXT_PUBLIC variables (non-secret API/Socket origins only).
Do not overwrite an existing working server or database connection.

Acceptance:
- Docker MongoDB starts healthy (`docker compose up -d`).
- Frontend starts.
- Backend starts.
- Health endpoint works.
- Database connection succeeds with valid config and fails safely with invalid config.
- No real secrets are committed.
- Existing tests/build remain green.

Run and report actual verification. Stop after Phase 1.
```

## Phase 2 — Room lifecycle and secure invitation

**Command:** `/goal`

```text
Implement Phase 2 only: Room lifecycle and secure invitation.

Implement or extend:
- Meeting persistence model.
- Participant persistence model.
- Create meeting API.
- Safe room metadata API (using `roomId` as the sole external identifier; `meetingId` ObjectId stays internal-only).
- Invitation-token and host-token validation (separate tokens, hashed server-side).
- Unified `POST /api/v1/meetings/:roomId/join` supporting `mode: "host"`, `mode: "guest"`, and `mode: "reconnect"` (`participantSessionToken` stored hashed as `sessionTokenHash`).
- Two-active-participant limit enforced atomically server-side (e.g. conditional update on `activeParticipantIds` or replica-set transaction).
- Leave (`POST /leave`) and authoritative host-only end (`POST /end`) APIs authenticated via `participantSessionToken`.
- Meeting state transitions: WAITING, ACTIVE, ENDED, EXPIRED.
- Participant states: JOINING, CONNECTED, RECONNECTING, DISCONNECTED, LEFT.

Security:
- Use cryptographically random room and capability values.
- Store hashes of raw invitation, host, and participant session tokens—never raw tokens.
- Do not put `hostToken` or `participantSessionToken` in URL query strings, and do not log tokens.
- Do not trust role, participant ID, or host status supplied by the browser.
- Make leave/end idempotent.
- Make `mode: "reconnect"` recover the same non-`LEFT` participant session within the configured grace period.
- Do not TTL-delete meeting history unless explicitly configured and documented.

Do not implement WebRTC or chat in this phase.

Acceptance tests:
- Host creates room.
- Valid guest joins.
- Invalid/expired invite rejected.
- Third active participant gets ROOM_FULL.
- Guest cannot end meeting.
- Host can end meeting.
- Duplicate leave is safe.
- Public response does not expose capability hashes.

Stop after Phase 2.
```

## Phase 3 — Socket.IO signaling

**Command:** `/goal`

```text
Implement Phase 3 only: Secure Socket.IO signaling.

Build:
- Socket authentication using a short-lived room-scoped session token or the existing auth mechanism.
- Server-authorized room join.
- Room-ready and participant events.
- WebRTC offer relay.
- WebRTC answer relay.
- ICE candidate relay.
- Target peer validation.
- Acknowledgements (`{ ok: true, data }` / `{ ok: false, error, requestId }`) and structured `server:error` events.
- Payload validation (using `roomId` as the wire identifier, never internal `meetingId`) and rate limits.

Important:
- Socket.IO carries signaling only, not camera/audio media.
- A client cannot choose arbitrary server room membership.
- Derive sender participant ID and role from the authenticated socket context.
- Relay SDP/ICE to the authorized target only.
- Ending a meeting uses authoritative `POST /api/v1/meetings/:roomId/end` (emitting `meeting:ended`); do not expose a guest-callable `meeting:end` socket action.
- Intentional leave uses `POST /api/v1/meetings/:roomId/leave`; handle raw socket disconnect as temporary `RECONNECTING`/`DISCONNECTED` grace recovery without creating duplicate participants.
- Do not broadcast sensitive signaling to unrelated sockets.

Do not implement camera/video components in this phase.

Acceptance:
- Authorized host and guest connect to their room.
- Unauthorized socket is rejected.
- Offer/answer/candidate reach only the intended peer.
- Malformed and oversized events are rejected.
- Host-only actions are authorized.
- Tests prove room isolation.

Stop after Phase 3.
```

## Phase 4 — WebRTC audio/video and meeting UI

**Command:** `/goal`

```text
Implement Phase 4 only: Real WebRTC audio/video and meeting UI.

Implement:
- Landing page create/join UI if missing.
- Pre-join camera preview and display name (strip `?token=` from guest URL via `history.replaceState` after reading it).
- Permission-aware camera/microphone acquisition.
- One lifecycle-managed RTCPeerConnection per participant page.
- SDP offer/answer using the approved signaling events.
- Trickle ICE candidate exchange.
- Perfect negotiation or deterministic offerer logic to prevent offer glare.
- Queue ICE candidates until the remote description is installed.
- Local and remote video/audio rendering.
- Mic mute/unmute and camera on/off.
- Participant tiles and state placeholders.
- Leave and host-end cleanup.
- STUN/TURN `iceServers` delivered by the backend join/reconnect response; do not use `NEXT_PUBLIC_STUN_URLS` or hard-code private credentials.

Do not filter a participant from the UI because video is disabled or temporarily missing. Show avatar/name and a clear state.

Cleanup invariants:
- Stop every acquired local MediaStreamTrack.
- Close RTCPeerConnection.
- Detach remote streams.
- Remove page-owned socket listeners.
- Cancel owned timers and retries.

Acceptance:
- Two separate browser clients can establish an actual media connection.
- Both see/hear each other.
- Camera and mic controls work.
- Camera-off state remains visible.
- Leave/end closes resources.
- Device permission errors are handled.

Run automated tests and clearly state whether a physical-device test was or was not possible. Stop after Phase 4.
```

## Phase 5 — Chat and MongoDB history

**Command:** `/goal`

```text
Implement Phase 5 only: Persistent meeting chat and history.

Implement:
- Chat message schema and indexes.
- Canonical write path: `POST /api/v1/meetings/:roomId/messages` calling a shared `chatService.sendMessage()` (optional `chat:send` socket alias must delegate to the exact same service).
- Socket `chat:new` broadcast only after successful MongoDB persistence.
- GET history endpoint with cursor pagination (read-only access remains valid after `ENDED` for authenticated meeting members).
- Idempotency key to prevent duplicate messages on retry.
- Sender identity derived from authenticated participant session.
- Participant join/leave timestamps and meeting start/end persistence.
- Meeting history view or a simple history section if time permits.

Security:
- Enforce room membership on read and write.
- Reject empty/oversized messages.
- Render message content as text; do not inject HTML.
- Do not trust sender ID/name/role from client payload.

Acceptance:
- Host sends a message; guest receives it in real time.
- Guest reply appears for host.
- Messages are stored in MongoDB exactly once.
- Reload retrieves persisted history.
- Non-member cannot read/send to room.
- Participant records show join/leave history.

Do not implement AI summaries/transcription. Stop after Phase 5.
```

## Phase 6 — Recovery, common errors, and security hardening

**Command:** `/goal`

```text
Implement Phase 6 only: Recovery and hardening.

Review the PRD failure matrix and add missing handling for:
- Permission denied.
- No camera/microphone.
- Device already in use.
- Room missing/full/expired/ended.
- Socket loss/reconnect.
- WebRTC disconnected/failed.
- ICE restart/reconnect path where supported.
- MongoDB unavailable during persistence.
- Host end while guest is disconnected.
- Tab/page cleanup.

Security review:
- Exact CORS origin allowlist.
- Security headers.
- Rate limits for create/join/chat/signaling.
- Payload validation.
- Capability hashing and expiry.
- Host/guest authorization.
- No secret/token/SDP/ICE candidate leakage in logs.
- Chat rendering safety.
- Database network access and credentials.

Do not add broad features.

Acceptance:
- Add/extend tests for critical failure cases.
- No participant duplication on reconnect.
- Unauthorized actions rejected server-side.
- UI has clear retry/leave outcomes.
- Report what still needs manual real-network verification.

Stop after Phase 6.
```

## Phase 7 — Deployment, README, and submission

**Command:** `/goal`

```text
Implement Phase 7 only: Deployment and assessment submission readiness.

Target the chosen deployment topology:
- Next.js (`vinext`) frontend on **Cloudflare Workers** (`cf` CLI + `cloudflare.config.ts`, current `compatibilityDate`, observability logs & traces enabled, non-secret `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_SOCKET_URL`).
- Long-running Express + Socket.IO backend on a **Render Web Service** (`render.yaml`, `/api/v1/health`, HTTPS/WSS, exact `WEB_ORIGIN` CORS allowlist, Bearer session auth). Document the Render free-tier 15-minute spin-down / cold-start caveat.
- Production MongoDB: **Render Private Service (Docker) + paid Persistent Disk** OR external **MongoDB Atlas** (keep `docker-compose.yml` for local dev). Never run MongoDB on an ephemeral free-tier Web Service disk.
- STUN/TURN relay reachable from external networks (no placeholder TURN credentials).

Do not assume a frontend-only host can run a persistent Socket.IO service.
Do not expose MongoDB publicly without network restrictions and authentication.
Do not deploy placeholder TURN credentials.

Prepare:
- Production environment variable checklist.
- Deployment configuration/documentation.
- README with product overview, features, architecture, setup, scripts, environment, API summary, testing and limitations.
- Architecture diagram.
- Known limitations and future-scaling notes.
- 5–7 minute demo script.
- Submission checklist with live URL, GitHub URL, video URL placeholders if not yet available.

Run build, lint, typecheck, automated tests, API smoke tests and deployed smoke tests where access exists.

Do not claim deployment is successful until the public URL has been opened and the two-person call has been verified from separate clients. If access/credentials are unavailable, document the exact blocker and provide the deployment steps.

Stop after Phase 7.
```

---

## Final reviewer prompt — independent assessment

Use after all phases, with `/plan` or a separate review task:

```text
Act as an independent senior engineer reviewing this internship assessment.
Do not modify code initially.

Compare the repository against the PRD and produce:
- Requirement-by-requirement evidence.
- Architecture and security review.
- WebRTC call-flow review.
- MongoDB persistence review.
- Socket.IO authorization review.
- Reconnection and cleanup review.
- Test coverage and gaps.
- Deployment verification status.
- Demo readiness assessment.

Classify each requirement as PASS, PARTIAL, FAIL, or NOT VERIFIED.
Cite exact files, test names, commands, and observed outputs.
Do not infer success from UI appearance or mocked tests.
Return prioritized blockers before suggesting polish.
Do not edit files until approval.
```
