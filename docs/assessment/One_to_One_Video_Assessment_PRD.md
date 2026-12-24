# One-to-One Real-Time Video Communication — Engineering PRD

**Document type:** Product Requirements Document + Technical Design + Delivery Playbook  
**Audience:** Internship candidate, engineering reviewer, Antigravity implementation agent  
**Product scope:** A small, reliable, publicly accessible 1:1 video-call application  
**Requirement source:** The assessment email screenshot supplied by the user  
**Status:** Ready for repository audit and phased implementation  

---

## 0. Executive summary

Build a small, complete web application that lets one person create a meeting room, share an invitation link, and connect with one other person for a real-time audio/video call. The application must persist meeting, participant, and chat history in MongoDB and handle common disconnections and errors cleanly.

The requested stack in the assessment is:

- React / Next.js
- Node.js + Express
- MongoDB
- Any suitable libraries, open-source solutions, or third-party real-time communication services

The submission requested in the assessment is:

1. Public live URL
2. GitHub repository
3. A 5–7 minute video walkthrough covering architecture, decisions, and a working demo
4. A brief explanation of how the design could scale for AI transcription and summaries, temporary recordings with auto-deletion, and monitoring for contact-detail sharing

The visible screenshot states a 72-hour deadline after receipt. The exact receipt time and remaining text below the screenshot are not available in the supplied image; confirm the complete email before treating a particular clock time as the deadline.

### Product principle

> Clarity and stability over over-engineering.

This is not a full Google Meet, Zoom, Slack, Zulip, or OctaviaFlow Connect replacement. The assessment asks for a dependable 1:1 product. Do not add multi-party conferencing, channels, team administration, billing, AI transcription, persistent personal memory, or a full project-management system to the MVP.

### Recommended architecture

- **Browser media:** Native WebRTC `RTCPeerConnection` for the 1:1 audio/video connection.
- **Signaling and live app events:** Socket.IO.
- **Frontend:** Next.js + React + TypeScript, deployed on **Cloudflare Workers** using `vinext` (Cloudflare's default Next.js-on-Workers toolchain).
- **Backend:** Node.js + Express + Socket.IO (attached to the same HTTP server), deployed as a long-running **Render Web Service** (HTTPS/WSS).
- **Database:** **MongoDB in Docker** (`docker-compose.yml` with a named persistent volume) for local development, using Mongoose or the MongoDB Node.js driver. For production: either **MongoDB as a Render Private Service (Docker) + paid Persistent Disk** or an external **MongoDB Atlas** cluster (see §13.1).
- **NAT traversal:** STUN plus a configurable TURN server. Prefer a self-hosted coturn deployment when the candidate controls the infrastructure; do not assume STUN alone is sufficient for public deployment.
- **Deployment:** Separate-origin HTTPS topology — Cloudflare Workers frontend (`WEB_ORIGIN`) communicating with Render Web Service backend (`PUBLIC_API_URL`, HTTPS/WSS), using `Authorization: Bearer <participantSessionToken>` (not fragile cross-site cookies), exact CORS allowlist, authenticated MongoDB, and reachable TURN.

The application server handles room authorization, signaling, and chat. The WebRTC peer connection carries audio/video. Socket.IO must never be used as a substitute for the media transport.

---

# 1. Source requirements and scope control

## 1.1 Requirements explicitly stated in the assessment

| ID | Requirement from assessment | MVP interpretation |
|---|---|---|
| R-01 | Create a room and join via link | Host creates a room; one guest joins through an unguessable invitation link |
| R-02 | Audio/video with mic, camera, leave/end controls | Two browser clients can exchange live audio/video and control local tracks |
| R-03 | APIs + MongoDB for meetings, participants, chat history | Persist meeting metadata, participant sessions/history, and chat messages |
| R-04 | Clean handling for disconnections and common errors | Explicit connection state, reconnection flow, permissions/device errors, room-full/ended states |
| R-05 | React/Next.js, Node.js + Express, MongoDB | Use this stack unless a documented existing codebase makes a safe alternative necessary |
| R-06 | Suitable libraries/open-source/third-party real-time service permitted | Prefer simple WebRTC + Socket.IO for 1:1; explain any service/library decision |
| R-07 | Publicly accessible deployment | Deploy on a suitable public platform; use HTTPS and verify real-device access |
| R-08 | Live URL and GitHub repository | Provide functioning URLs and a readable repository |
| R-09 | 5–7 minute walkthrough video | Show architecture, key decisions, working call, persistence, and recovery |
| R-10 | Briefly explain future AI transcription/summaries, temporary recordings with auto-deletion, and contact-detail sharing monitoring | Document future design; these are not stated as required MVP implementations |

## 1.2 MVP non-goals

The following are explicitly outside the MVP unless the employer clarifies otherwise:

- More than two active participants in one room.
- SFU infrastructure / group conferencing.
- Meeting calendar, recurring meetings, workspace, channels, threaded discussions, DMs, team directory, tasks, or admin console.
- AI transcription, AI summaries, speech diarization, or personal meeting memory.
- Recording, recording playback, or automatic recording deletion.
- Contact-detail detection or moderation automation.
- Payment gateway, subscriptions, paid plans, billing, or metering.
- Native mobile applications.
- End-to-end encrypted signaling/media beyond WebRTC's transport protections and the application's normal HTTPS/TLS controls; do not claim E2EE without a reviewed design.

## 1.3 Scope rule

Every proposed feature must be classified as one of:

- **MVP:** Required by the assessment and necessary to demonstrate it.
- **Reliability:** Necessary to make the required path work robustly.
- **Future design note:** Explain in the README/demo; do not build now.
- **Out of scope:** Do not implement for this assessment.

If an implementation choice threatens the core create → invite → join → call → persist → leave flow, defer the enhancement.

---

# 2. Product definition and user journeys

## 2.1 Roles

For the minimal assessment, support two room roles:

- **Host:** Creates the room, receives a host capability, can end the room, and can invite one guest.
- **Guest:** Uses the invitation link, enters a display name, and joins the host.

If a complete authentication system already exists in the repository, reuse it. Do not build a full identity platform only for this assessment. If there is no authentication, use short-lived, room-scoped capabilities and clearly explain that this is a demo identity model—not a full account system.

## 2.2 Host journey

1. Open the landing page.
2. Click **Create meeting**.
3. Optionally enter a meeting title and display name.
4. Backend creates a room with a random, non-sequential `roomId`, an invitation token, and a separate one-time `hostToken` (storing only cryptographic hashes server-side).
5. Host opens the pre-join screen (keeping `hostToken` in `sessionStorage` or an `HttpOnly` cookie, never in the URL) and tests camera/microphone.
6. Host joins the room via `POST /api/v1/meetings/:roomId/join` (`mode: "host"`), receives `participantSessionToken`, short-lived `socketToken`, and `iceServers`, and transitions the room to `ACTIVE`.
7. Host copies and shares the guest invitation link.
8. Guest joins; the two peers establish the WebRTC connection.
9. Host can mute/unmute, enable/disable camera, use chat, and end the meeting.
10. Meeting and participant state is finalized; chat history remains retrievable according to the configured retention policy.

## 2.3 Guest journey

1. Open the invitation link.
2. Pre-join page reads the invite token, strips `?token=...` from the visible browser URL (`history.replaceState`), and checks safe room metadata.
3. Guest enters a display name, sees a pre-join device preview, and grants camera/microphone permission.
4. Guest joins via `POST /api/v1/meetings/:roomId/join` (`mode: "guest"`). Backend atomically validates invite token hash, room status, expiry, and remaining capacity, then returns `participantSessionToken`, short-lived `socketToken`, and `iceServers`.
5. Guest sees/hears the host, can use chat and local media controls, and can leave.
6. If disconnected or refreshed during the grace period, the client reconnects using `participantSessionToken` (`mode: "reconnect"`) without creating a duplicate participant record or hitting `ROOM_FULL`.

## 2.4 Room states

Use a finite state model. Do not infer room status only from connected sockets.

- `WAITING`: Room created; no call has started.
- `ACTIVE`: At least one participant has joined and the room is available for the second participant.
- `ENDED`: Host ended the room or the room was closed by an explicit server policy.
- `EXPIRED`: Invitation or room lifetime elapsed according to configured policy.

Participant states:

- `JOINING`
- `CONNECTED`
- `RECONNECTING`
- `DISCONNECTED` (temporary grace period)
- `LEFT`

A socket disconnect does not immediately mean the user intentionally left. Mark the participant as `RECONNECTING`/`DISCONNECTED`, allow a bounded recovery grace period, and only finalize the participant session after explicit leave or grace-period expiry.

---

# 3. UX and page requirements

The assessment needs a few clear screens, not a large collaboration suite.

## 3.1 Landing page `/`

Components:

- Product title and concise value proposition.
- **Create meeting** primary action.
- **Join meeting** field for pasted invitation URL or room link.
- Clear validation and loading states.
- No fake meeting data presented as real.

Acceptance:

- Create action reaches the create API and navigates to the correct room/pre-join flow.
- Join action parses only supported invite URL formats and gives a clear error for invalid links.

## 3.2 Pre-join page `/meeting/[roomId]/join`

Components:

- Self-camera preview (or a clear camera-off placeholder).
- Display name field.
- Microphone toggle.
- Camera toggle.
- Input device selection only if supported reliably by the browser/SDK implementation.
- Permission/device status.
- Join meeting action.

Acceptance:

- Permission denial does not crash the page.
- Camera-off or microphone-off joining is possible.
- No camera/mic stream starts before the user explicitly enters the pre-join/join flow.
- Every acquired media track is stopped when the user leaves or abandons the flow.

## 3.3 Active meeting page `/meeting/[roomId]`

Components:

- Local video tile.
- Remote video tile or waiting/connecting placeholder.
- Participant display names.
- Mic state and camera state.
- Connection/reconnecting status.
- Mic toggle.
- Camera toggle.
- Leave button for any participant.
- End meeting button for host only.
- Chat side panel or drawer.
- Meeting state banner for waiting, reconnecting, ended, or failed.

Acceptance:

- Each connected room participant is represented in the UI even when their camera is off or video track is temporarily unavailable.
- Remote audio/video attaches and detaches without leaking old tracks or peer connections.
- Host-only controls are hidden in the UI and also enforced by the backend.
- On room end, both clients receive a room-ended state and close media resources.

## 3.4 Ended / error states

Provide understandable states for:

- Meeting ended by host.
- Room does not exist.
- Invitation invalid or expired.
- Room is full.
- Camera/microphone permission denied.
- No camera/microphone found.
- Device is already in use.
- Browser does not support required APIs.
- Signaling server unavailable.
- WebRTC connection failed.
- Temporary network interruption.

Do not display raw stack traces, internal MongoDB errors, tokens, or server secrets to users.

---

# 4. System architecture

## 4.1 Logical architecture

```mermaid
flowchart TB
  subgraph BrowserA[Host browser]
    AUI["Next.js UI (Cloudflare Workers / vinext)"]
    ADevice[Camera and microphone]
    AWebRTC[RTCPeerConnection]
    ASocket[Socket.IO client]
    AUI --> ADevice
    AUI --> AWebRTC
    AUI --> ASocket
  end

  subgraph Server["Application server (Render Web Service)"]
    HTTP[Express REST API]
    IO[Socket.IO signaling and chat]
    Auth[Room capability validation]
    Services[Meeting and participant services]
    HTTP --> Auth
    IO --> Auth
    Auth --> Services
  end

  subgraph Database["MongoDB (Docker local / Render Private or Atlas)"]
    Meetings[(meetings)]
    Participants[(participants)]
    Messages[(chatMessages)]
    Services --> Meetings
    Services --> Participants
    Services --> Messages
  end

  subgraph BrowserB[Guest browser]
    BUI["Next.js UI (Cloudflare Workers / vinext)"]
    BDevice[Camera and microphone]
    BWebRTC[RTCPeerConnection]
    BSocket[Socket.IO client]
    BUI --> BDevice
    BUI --> BWebRTC
    BUI --> BSocket
  end

  subgraph Network[ICE / NAT traversal]
    STUN_TURN["STUN / TURN relay"]
  end

  ASocket <--> IO
  BSocket <--> IO
  AWebRTC -.-> STUN_TURN
  BWebRTC -.-> STUN_TURN
  AWebRTC <-->|Encrypted media over ICE path| BWebRTC
  HTTP <--> AUI
  HTTP <--> BUI
```

## 4.2 Responsibilities

### Frontend

- Render landing, pre-join, active meeting, chat, and ended/error states.
- Request and release local media.
- Create and manage one `RTCPeerConnection` per browser participant in the room.
- Exchange SDP/ICE messages through Socket.IO.
- Render remote tracks.
- Send chat messages and load persisted history via APIs.
- Recover UI state after temporary socket/network interruption.

### Express backend

- Create and validate meetings.
- Issue and verify room-scoped capabilities.
- Enforce maximum two active participant sessions.
- Maintain participant status and room lifecycle.
- Expose REST APIs for room, participants, and chat history.
- Apply validation, rate limits, CORS policy, security headers, and consistent errors.

### Socket.IO server

- Authenticate every socket using a short-lived room-scoped session token or the existing authentication system.
- Join sockets to server-authorized room names only after validation.
- Relay offer, answer, and ICE candidate messages to the intended peer.
- Broadcast participant, meeting, and chat events.
- Acknowledge accepted/rejected client actions.
- Never trust client-supplied sender ID, role, or arbitrary room name.

### WebRTC

- Carry audio/video directly between the two browsers when a direct route is available.
- Use ICE to discover candidate paths.
- Use STUN for public address discovery and TURN relay when direct connectivity cannot succeed.
- Use trickle ICE to exchange candidates as they are gathered.
- Close peer connection and media tracks when leaving or ending.

### MongoDB

- Persist meeting metadata.
- Persist participant sessions/history.
- Persist chat messages.
- Support indexed chronological retrieval.
- Keep secrets hashed; never store raw invitation or host capabilities.

## 4.3 Greenfield repository layout

Use this only if the repository is empty or a new project is explicitly approved. If a working repository already exists, preserve its conventions and adapt the smallest number of files.

```text
one-to-one-video/
├── apps/
│   ├── web/                         # Next.js + React + TypeScript (Cloudflare Workers via vinext)
│   │   ├── app/
│   │   │   ├── page.tsx
│   │   │   ├── meeting/[roomId]/join/page.tsx
│   │   │   ├── meeting/[roomId]/page.tsx
│   │   │   └── meeting/[roomId]/ended/page.tsx
│   │   ├── components/
│   │   │   ├── meeting/
│   │   │   ├── media/
│   │   │   └── chat/
│   │   ├── hooks/
│   │   ├── lib/
│   │   ├── cloudflare.config.ts     # Cloudflare Workers config (cf CLI, current compatibilityDate + observability)
│   │   └── tests/
│   └── api/                         # Express + Socket.IO (Render Web Service)
│       └── src/
│           ├── config/
│           ├── middleware/
│           ├── modules/
│           │   ├── meetings/
│           │   ├── participants/
│           │   └── chat/
│           ├── realtime/
│           ├── database/
│           ├── utils/
│           └── server.ts
├── packages/
│   └── contracts/                   # Shared event/API schemas if useful
├── infra/
│   └── coturn/                      # Optional self-hosted TURN config/docs
├── docs/
│   ├── assessment/                  # PRD, phase prompts, architecture diagram
│   ├── phase-status.md              # Phase completion and verification log
│   ├── architecture.md
│   ├── decisions.md
│   └── demo-script.md
├── docker-compose.yml               # Local MongoDB (pinned tag, 127.0.0.1 bind, persistent volume, auth)
├── render.yaml                      # Render Blueprint (Express + Socket.IO Web Service)
├── .env.example
├── .gitignore
└── README.md
```

Do not introduce a monorepo only for fashion. A simpler two-folder layout (`client/`, `server/`) is equally acceptable if it makes the assessment easier to finish.

---

# 5. WebRTC design requirements

## 5.1 Signaling flow

1. Both clients join the authorized Socket.IO room.
2. Both report ready state.
3. Use a deterministic offer initiator or implement the WebRTC **perfect negotiation** pattern to handle simultaneous offers/glare.
4. Initiator creates an SDP offer and calls `setLocalDescription`.
5. Server validates and relays the offer to the other participant only.
6. Receiver calls `setRemoteDescription`, creates an answer, calls `setLocalDescription`, and relays the answer.
7. Initiator calls `setRemoteDescription`.
8. Each peer emits ICE candidates as they are discovered; server relays them to the other participant.
9. Receiver calls `addIceCandidate` for candidates after the remote description is set; queue early candidates until safe to apply.
10. Observe `connectionState`, `iceConnectionState`, `signalingState`, and track events.

Do not implement a fragile custom negotiation sequence without handling duplicate messages, out-of-order candidates, simultaneous offers, reconnection, and cleanup.

## 5.2 Peer connection configuration

- Read ICE servers from server-provided, environment-backed configuration.
- Support one or more STUN URLs and TURN URLs/credentials.
- Do not hard-code a single public STUN server as the only connectivity solution.
- TURN credentials must be short-lived where possible; do not expose long-lived TURN secrets in the frontend bundle.
- Use relay-only mode only in a diagnostic test to prove TURN works; production should normally allow ICE to choose a suitable path.
- Configure candidate privacy/logging thoughtfully; do not persist raw ICE candidate IP details unless strictly necessary for debugging and disclosed.

Example shape (server-provided via `POST /api/v1/meetings/:roomId/join` — never build from `NEXT_PUBLIC_*` variables):

```ts
// Returned by the backend from server-only STUN_URLS / TURN_* env config
const configuration: RTCConfiguration = {
  iceServers: joinResponse.iceServers,
};
```

Do not define `NEXT_PUBLIC_STUN_URLS` or put private TURN passwords in any `NEXT_PUBLIC_*` variable. The backend constructs `iceServers` from server-only environment config and delivers short-lived TURN credentials (where supported) on join and reconnect.

## 5.3 Media lifecycle

- Ask for media only after explicit user action.
- Request only needed devices; allow audio-only or camera-off join.
- Keep a single authoritative local media stream per meeting page.
- Track enable/disable should update local track state and notify peer as needed.
- Stop all acquired tracks on leave, end, unmount, and abandoned pre-join.
- Close `RTCPeerConnection` on terminal exit.
- Detach old remote streams when tracks end or peer changes.
- Handle device changes and permission revocation gracefully.
- Avoid creating multiple peer connections during rerenders; keep lifecycle in a dedicated hook/service with explicit start/stop methods.

## 5.4 Participant visibility

Do not filter participant tiles by video presence or connection quality. A connected participant remains visible as a tile with avatar/name/status if their camera is disabled or video track is temporarily missing. For a 1:1 room, the other participant tile should always have a meaningful state: waiting, connecting, live, reconnecting, camera off, or left.

## 5.5 TURN is a real deployment requirement

STUN-only demos can work on a developer's network but fail behind symmetric NATs, restrictive corporate firewalls, or some mobile networks. Configure a TURN relay for reliable public testing. A self-hosted coturn server is a reasonable open-source option if the candidate can deploy and operate it. If a managed TURN provider is chosen, disclose it in the README because it introduces a third-party service dependency.

---

# 6. Backend API contract

All endpoints use `/api/v1`. Validate request bodies and route parameters. Return consistent JSON errors, and do not leak internal stack traces.

**Wire identifier rule:** `roomId` (opaque random string) is the **only** external meeting identifier across all REST URLs, JSON payloads, and Socket.IO events. MongoDB's internal `meetingId` (`ObjectId`) is never exposed to or accepted from clients.

**Session auth rule:** Endpoints after `POST /meetings` and initial `POST /join` authenticate using the caller's `participantSessionToken` (via `Authorization: Bearer <token>` or an `HttpOnly; SameSite=Lax; Secure` cookie in same-origin/proxy deployments). The server derives `roomId`, `participantId`, and `role` strictly from the verified session hash—never from the request body or query string. For cross-origin deployments without shared cookies, store `hostToken` and `participantSessionToken` in `sessionStorage` or memory (cleared on leave/end), never in URL query strings, `localStorage`, or logs.

## 6.1 Response convention

Success:

```json
{
  "data": {},
  "requestId": "req_..."
}
```

Error:

```json
{
  "error": {
    "code": "ROOM_FULL",
    "message": "This meeting already has two active participants."
  },
  "requestId": "req_..."
}
```

## 6.2 Endpoints

### `POST /api/v1/meetings`

Create a room.

Request:

```json
{
  "title": "Technical discussion",
  "hostDisplayName": "Alice"
}
```

Response (raw secrets shown once only; store hashes server-side; meeting remains `WAITING` with `hostParticipantId` reserved until the host calls `/join`):

```json
{
  "data": {
    "meeting": {
      "roomId": "opaque-random-id",
      "title": "Technical discussion",
      "status": "WAITING",
      "maxParticipants": 2,
      "createdAt": "2026-01-01T10:00:00.000Z",
      "inviteExpiresAt": "2026-01-01T11:00:00.000Z"
    },
    "inviteUrl": "https://app.example/meeting/opaque-random-id/join?token=...",
    "hostToken": "one-time-host-capability-never-put-in-url"
  },
  "requestId": "req_..."
}
```

Security requirements:

- Room ID must be unpredictable and non-sequential.
- Invitation capability must have high entropy.
- Store only a cryptographic hash of the invite/host capability (`inviteTokenHash`, `hostCapabilityHash`).
- Never log raw tokens.
- Set an explicit invitation expiry policy.
- Host secret (`hostToken`) must not be the same as the guest `inviteToken`.
- In same-origin/proxy deployments, `hostToken` may additionally/alternatively be issued as an `HttpOnly; SameSite=Lax; Secure` cookie scoped to the room path.

### `GET /api/v1/meetings/:roomId`

Return safe room metadata only (`roomId`, `title`, `status`, `maxParticipants`, `createdAt`, `inviteExpiresAt`, `endedAt`). Do not return internal `meetingId`, invitation/host/session hashes, internal socket IDs, or private participant data.

### `POST /api/v1/meetings/:roomId/join`

Accepts a discriminated union supporting host join, guest join, and reconnect recovery:

```json
// 1. Host join (initial or pre-join refresh before participantSessionToken exists)
{
  "mode": "host",
  "hostToken": "...",
  "displayName": "Alice"
}

// 2. Guest join (from invitation link)
{
  "mode": "guest",
  "inviteToken": "...",
  "displayName": "Bob"
}

// 3. Reconnect (tab refresh or socket/session recovery within grace period)
{
  "mode": "reconnect",
  "participantSessionToken": "..."
}
```

Behavior:

- **`mode: "host"`:** Verify `hostToken` hash against `meetings.hostCapabilityHash` and verify room is not `ENDED`/`EXPIRED`. Create or recover the `HOST` participant (`hostParticipantId`) idempotently, rotate/issue `participantSessionToken` (storing only `sessionTokenHash`), and transition room `WAITING` → `ACTIVE`.
- **`mode: "guest"`:** Verify `inviteToken` hash against `meetings.inviteTokenHash`, expiry, and room not `ENDED`/`EXPIRED`. Atomically enforce max two active (non-`LEFT`) participants (via atomic conditional update on `meetings.activeParticipantIds` for standalone MongoDB compatibility, or a transaction on replica sets/Atlas). If two active participants already exist—even if the caller holds the same `inviteToken` without a matching `participantSessionToken`—return `ROOM_FULL`. Create a new `GUEST` participant and issue `participantSessionToken` (stored hashed as `sessionTokenHash`).
- **`mode: "reconnect"`:** Verify `participantSessionToken` hash against `participants.sessionTokenHash`, verify meeting is not `ENDED`/`EXPIRED`, participant is not `LEFT`, and `reconnectUntil` grace period has not elapsed. Recover the **same** participant record without duplicating it or counting against capacity, update `status`/`lastSeenAt`, and issue a fresh short-lived `socketToken` and `iceServers`.
- Never trust a client-provided `role` or `participantId`.
- If a guest intentionally leaves (`status: "LEFT"`), `mode: "reconnect"` rejects the old session; rejoining with an unexpired `inviteToken` requires capacity < 2 and creates a fresh participant session so prior join/leave history stays intact.

Response:

```json
{
  "data": {
    "roomId": "opaque-random-id",
    "participant": {
      "participantId": "opaque-id",
      "displayName": "Bob",
      "role": "GUEST",
      "status": "JOINING"
    },
    "participantSessionToken": "opaque-session-token-for-auth-and-reconnect",
    "socketToken": "short-lived-room-scoped-token",
    "iceServers": []
  },
  "requestId": "req_..."
}
```

*(In same-origin deployments, `participantSessionToken` may also be set as an `HttpOnly; SameSite=Lax; Secure` cookie.)*

### `POST /api/v1/meetings/:roomId/leave`

Authenticated via `participantSessionToken`. Records intentional leave (`status: "LEFT"`, `leftAt`), removes `participantId` from `activeParticipantIds`, and broadcasts `participant:left` to the room. Must be idempotent.

### `POST /api/v1/meetings/:roomId/end`

**Single authoritative endpoint for ending a meeting.** Authenticated via `participantSessionToken` with server-verified `role === "HOST"` (reject guests with `403 FORBIDDEN`). Transitions meeting to `ENDED`, persists `endedAt`, marks remaining active participants left/ended, broadcasts `meeting:ended` to the room, and cleans up signaling room state. Idempotent if already `ENDED`. Do not rely only on hiding the button in the frontend.

### `GET /api/v1/meetings/:roomId/participants`

Return safe participant roster and statuses (never `sessionTokenHash` or socket IDs). Limited to authenticated members of that room (read-only access remains valid after `ENDED` for participants holding a valid `participantSessionToken` for that meeting).

### `GET /api/v1/meetings/:roomId/messages?before=<cursor>&limit=30`

Return messages in chronological order using cursor pagination. Validate and cap `limit` (for example maximum 100). Limited to authenticated members of that room (read-only access remains valid after `ENDED` so history remains retrievable).

### `POST /api/v1/meetings/:roomId/messages`

**Canonical chat write path.** Authenticated via `participantSessionToken` (requires meeting not `ENDED`/`EXPIRED` and participant not `LEFT`). Calls the shared `chatService.sendMessage()` to persist the message with a client-generated `messageId` idempotency key (unique per meeting), deriving sender from the authenticated session, and emits `chat:new` to the Socket.IO room **only after successful persistence**. Repeating the same `messageId` returns the existing message without creating a duplicate or double-broadcasting.

### `GET /api/v1/health`

Return application liveness only. Do not expose environment variables, connection strings, or infrastructure secrets. A separate readiness check may verify MongoDB connectivity without returning sensitive details.

---

# 7. Socket.IO event contract

## 7.1 General rules

- Authenticate socket connection using the short-lived room-scoped `socketToken` issued by `POST /api/v1/meetings/:roomId/join` (or an existing verified session).
- Use `roomId` as the only external meeting identifier in Socket.IO payloads; never expose or accept MongoDB `meetingId` (`ObjectId`).
- Server determines room membership; client cannot join an arbitrary room by naming it.
- Server derives `senderParticipantId` and role from the authenticated socket context.
- Validate every event with a shared schema (Zod or equivalent).
- Apply payload size limits and event rate limits.
- Use acknowledgement callbacks with a consistent shape: `{ ok: true, data }` on success, or `{ ok: false, error: { code, message }, requestId }` on failure.
- Do not send SDP/ICE to every participant if the room could ever expand; route to the authorized target peer.
- Ending a meeting uses the authoritative `POST /api/v1/meetings/:roomId/end` REST endpoint (which emits `meeting:ended`). Do not expose an unauthenticated or guest-callable `meeting:end` socket command; if a socket command is ever added, it must delegate to the exact same host-authorized service.
- Intentional leave uses `POST /api/v1/meetings/:roomId/leave` (which emits `participant:left`). A raw socket `disconnect` transitions the participant to `RECONNECTING`/`DISCONNECTED` for the bounded grace period instead of immediately finalizing `LEFT`.

## 7.2 Events

| Event | Direction | Purpose |
|---|---|---|
| `room:join` | Client → Server | Confirm join after socket authentication; server joins authorized room and acks |
| `room:joined` | Server → Client | Initial safe room state and peer roster |
| `participant:joined` | Server → Others | Notify new peer |
| `participant:state` | Both via server | Mic/camera/connection state update |
| `webrtc:offer` | Client → Server → Target | Relay SDP offer to one peer |
| `webrtc:answer` | Client → Server → Target | Relay SDP answer to one peer |
| `webrtc:ice-candidate` | Client → Server → Target | Relay trickled ICE candidate |
| `chat:send` | Client → Server *(optional)* | Optional socket alias for `POST /api/v1/meetings/:roomId/messages`; must call the same `chatService.sendMessage()` and ack after persistence |
| `chat:new` | Server → Room | Broadcast persisted message (emitted after MongoDB commit) |
| `participant:reconnecting` | Server → Room | Temporary loss of signaling connection |
| `participant:left` | Server → Room | Intentional/permanent leave (from `POST /leave` or grace-period expiry) |
| `meeting:ended` | Server → Room | Broadcast after host calls `POST /api/v1/meetings/:roomId/end` |
| `server:error` | Server → Client | Safe application error (`{ code, message, requestId }`) |

Example signaling payload:

```json
{
  "roomId": "opaque-random-id",
  "targetParticipantId": "peer-id",
  "negotiationId": "unique-negotiation-id",
  "description": {
    "type": "offer",
    "sdp": "..."
  }
}
```

Server rules:

1. Verify sender is an active member of that meeting.
2. Verify target is the other current participant.
3. Verify room is not ended/expired.
4. Validate payload shape and maximum size.
5. Relay only to the authenticated target socket.
6. Rate-limit renegotiations and candidate events.

For ICE candidates, handle candidates that arrive before remote description is installed by queuing them on the receiving client and applying them after `setRemoteDescription` succeeds.

---

# 8. MongoDB data model

Use three core collections. Mongoose schemas are acceptable; if the existing repository uses the native driver, preserve it rather than migrating for preference.

**Docker MongoDB note:** Local development runs MongoDB in Docker (`docker-compose.yml`) as a **standalone** instance by default (with authentication and a named volume bound to `127.0.0.1`). Standalone MongoDB does not support multi-document transactions, so max-2 participant capacity must be enforced with an atomic conditional update on `meetings.activeParticipantIds` (which also works cleanly on replica sets and Atlas).

`roomId` (opaque string) is the public wire identifier; `meetingId` (`ObjectId`) is strictly an internal MongoDB foreign key and is never exposed in API or Socket.IO payloads.

## 8.1 `meetings`

```ts
interface Meeting {
  _id: ObjectId;
  roomId: string;                   // random opaque identifier, unique index
  title: string;
  status: 'WAITING' | 'ACTIVE' | 'ENDED' | 'EXPIRED';
  hostParticipantId: string;
  activeParticipantIds: string[];   // non-LEFT participants; enforced atomically <= maxParticipants
  inviteTokenHash: string;          // never raw invite token
  hostCapabilityHash: string;       // never raw host capability
  maxParticipants: 2;
  createdAt: Date;
  startedAt?: Date;
  endedAt?: Date;
  inviteExpiresAt: Date;
  roomExpiresAt?: Date;
  updatedAt: Date;
}
```

Indexes:

- Unique `{ roomId: 1 }`
- `{ status: 1, createdAt: -1 }`
- Optional TTL only for a deliberately temporary invitation/session document; do not casually TTL-delete meeting history.

## 8.2 `participants`

```ts
interface MeetingParticipant {
  _id: ObjectId;
  participantId: string;             // opaque stable ID for this meeting session
  meetingId: ObjectId;               // internal FK to meetings._id (never on wire)
  role: 'HOST' | 'GUEST';
  displayName: string;
  sessionTokenHash: string;          // hash of participantSessionToken; never exposed
  status: 'JOINING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED' | 'LEFT';
  joinedAt: Date;
  lastSeenAt: Date;
  leftAt?: Date;
  reconnectUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}
```

Indexes:

- Unique `{ participantId: 1 }`
- `{ meetingId: 1, joinedAt: 1 }`
- `{ meetingId: 1, status: 1 }`

Do not persist transient Socket.IO socket IDs as stable identity. They change on reconnection. If a current socket mapping is required, keep it in memory or Redis for the single-node assessment and document its lifecycle.

## 8.3 `chatMessages`

```ts
interface ChatMessage {
  _id: ObjectId;
  messageId: string;                 // client idempotency ID, unique per meeting
  meetingId: ObjectId;
  senderParticipantId: string;       // derive from authenticated socket/session
  senderDisplayName: string;         // server-resolved safe snapshot
  type: 'TEXT';
  text: string;
  createdAt: Date;
}
```

Indexes:

- Unique `{ meetingId: 1, messageId: 1 }`
- `{ meetingId: 1, createdAt: -1 }`

Validation:

- Trim whitespace and reject empty messages.
- Set a reasonable maximum message length.
- Escape/render as text; do not dangerously inject HTML.
- Keep chat access limited to room participants/authorized host.

## 8.4 Data retention

The assessment requires history persistence but does not define a retention duration. Do not silently invent a destructive policy. Make retention configurable and document the default chosen for the demo. If future temporary recordings are implemented, delete the actual object/file in a background worker and then delete/update its metadata. A MongoDB TTL index deletes MongoDB documents, not files in object storage.

---

# 9. Reliability and error-handling specification

## 9.1 Required cases

| Scenario | Expected behavior |
|---|---|
| User denies camera permission | Show useful explanation; allow camera-off/audio-only path if possible |
| User denies microphone permission | Show useful explanation; allow muted/camera-only join if product policy permits |
| No camera or mic found | Show device unavailable state; do not crash |
| Device already in use | Show actionable error and allow retry/device change |
| Guest uses invalid link | Show invalid/expired link state; do not expose internal details |
| Third participant attempts join | Return `ROOM_FULL`; do not create a ghost participant |
| Host ends meeting | Server marks ended and notifies both clients; client cleans up media |
| Guest intentionally leaves | Persist leave and notify host |
| Socket disconnects briefly | Show reconnecting; attempt Socket.IO reconnect and resume validated session |
| WebRTC `disconnected` | Wait a short bounded recovery interval; inspect stats/state; avoid immediate destructive cleanup |
| WebRTC `failed` | Attempt ICE restart when appropriate; if that fails, offer reconnect/rejoin path |
| Signaling server unavailable | Show reconnecting/error state and stop emitting unbounded retries |
| MongoDB unavailable | Return service-unavailable error for persistence actions; do not falsely show a saved message |
| Browser unsupported/insecure context | Explain HTTPS/secure-context requirement and supported browser guidance |
| Page closes unexpectedly | Server heartbeat/timeout marks participant disconnected, then finalizes after grace period |

## 9.2 Reconnection policy

- Use Socket.IO's built-in reconnection behavior with bounded exponential backoff and a maximum attempt policy appropriate to the product.
- Do not create a second participant record on every reconnect.
- Re-authenticate via `POST /api/v1/meetings/:roomId/join` (`mode: "reconnect"`) using `participantSessionToken` (verified against `sessionTokenHash`) to obtain a fresh short-lived `socketToken` and `iceServers`; do not trust old socket membership.
- Rejoin only after the server confirms the same participant session remains valid (not `LEFT`, within `reconnectUntil`, and meeting not `ENDED`/`EXPIRED`).
- Reconcile participant roster and room state after reconnect.
- For WebRTC, observe `iceConnectionState` and `connectionState`; attempt ICE restart only when the peer connection is in a recoverable state.
- Prevent concurrent renegotiation races; use deterministic offerer logic or the perfect-negotiation pattern.
- If host ended/room expired while client was disconnected, do not rejoin the room.

## 9.3 Cleanup invariants

On intentional leave, host end, terminal failure, and page teardown:

- Stop every local `MediaStreamTrack` acquired by the meeting page.
- Close the `RTCPeerConnection`.
- Detach remote media elements and clear `srcObject`.
- Remove Socket.IO event listeners registered by the meeting page.
- Leave the authorized signaling room.
- Cancel retry/reconnect timers owned by the component.
- Persist leave/end idempotently where the network allows; server-side timeout is fallback.

---

# 10. Security and privacy requirements

1. **HTTPS:** Public deployment must use HTTPS because camera/microphone capture requires a secure context, except local development on localhost.
2. **Room capabilities:** Use cryptographically strong random invitation and host capabilities. Store hashes only. Never log raw tokens.
3. **Authorization:** Every REST endpoint and Socket.IO event verifies meeting membership and role.
4. **Room capacity:** Enforce max two active participants atomically on the server/database path. Do not trust a client-side participant count.
5. **Host authority:** Only the host can end the meeting. Server validates it.
6. **Socket room isolation:** A client cannot join an arbitrary room by sending a room name. Server authorizes before `socket.join`.
7. **Validation:** Validate params, JSON bodies, socket payloads, display names, and message content.
8. **Rate limiting:** Protect room creation, join attempts, socket events, signaling renegotiation, and chat sends.
9. **CORS:** Allow only configured frontend origins in production.
10. **Security headers:** Use appropriate HTTP security headers and a restrictive Content Security Policy where compatible with the deployment.
11. **Secrets:** Keep Mongo URI, session signing keys, TURN secrets, and deployment credentials server-only. Never prefix private values with `NEXT_PUBLIC_`.
12. **Logging:** Do not log access tokens, message contents unnecessarily, SDP, raw ICE candidates, or media.
13. **XSS:** Render chat as text; sanitize any allowed rich text.
14. **Abuse controls:** Expiring links, room capacity, rate limits, and ability for host to end a session.
15. **Data minimization:** Store only what is needed by the assessment; define deletion/retention policy in README.

For guest links, strip the invitation token from the visible browser URL after exchanging it for a short-lived room session where feasible. Set a restrictive referrer policy and ensure analytics/logging do not collect invitation tokens.

---

# 11. Environment configuration

Provide `.env.example` with placeholders only. Never commit actual secrets.

```dotenv
# Web app (non-secret public origins only; never place TURN creds or secrets here)
NEXT_PUBLIC_API_URL=http://localhost:4000
NEXT_PUBLIC_SOCKET_URL=http://localhost:4000

# API server
NODE_ENV=development
PORT=4000
WEB_ORIGIN=http://localhost:3000
PUBLIC_API_URL=http://localhost:4000

# Database (local Docker Compose MongoDB; replace placeholders before running)
MONGO_INITDB_ROOT_USERNAME=replace-with-local-user
MONGO_INITDB_ROOT_PASSWORD=replace-with-local-password
MONGO_DB_NAME=one_to_one_video
MONGODB_URI=mongodb://replace-with-local-user:replace-with-local-password@127.0.0.1:27017/one_to_one_video?authSource=admin

# Production origin examples (set in Cloudflare Workers / Render dashboards, never commit):
# Cloudflare frontend:
#   NEXT_PUBLIC_API_URL=https://<your-render-service>.onrender.com
#   NEXT_PUBLIC_SOCKET_URL=https://<your-render-service>.onrender.com
# Render backend:
#   WEB_ORIGIN=https://<your-worker-domain>
#   PUBLIC_API_URL=https://<your-render-service>.onrender.com
#   MONGODB_URI=<Render Private Service MongoDB URI or Atlas SRV URI>

# Cryptographic secrets - generate locally; never commit
SESSION_SIGNING_SECRET=replace-with-long-random-secret
TOKEN_HASH_PEPPER=replace-with-long-random-secret

# WebRTC ICE configuration
STUN_URLS=stun:your-stun-host:3478
TURN_URL=turn:your-turn-host:3478
TURN_USERNAME=replace-me
TURN_CREDENTIAL=replace-me

# Room policy
INVITE_TTL_MINUTES=60
ROOM_MAX_PARTICIPANTS=2
RECONNECT_GRACE_SECONDS=45
CHAT_MAX_LENGTH=2000
```

Important:

- Do not put `MONGODB_URI`, signing secrets, token peppers, or TURN credentials in browser-visible variables.
- The example TURN values are placeholders; do not deploy with them.
- The backend should supply safe, short-lived ICE configuration where possible. If long-lived TURN credentials are unavoidable for a prototype, document the limitation and restrict the credential's exposure/permissions.
- Ensure `.env*` is ignored except `.env.example`.

---

# 12. Testing strategy and definition of done

## 12.1 Unit tests

- Room ID and token generation.
- Invitation token hashing/verification.
- Room state transitions.
- Room capacity logic.
- Host-only authorization.
- Participant reconnect identity.
- Chat validation and length constraints.
- Message idempotency.
- Request/socket schema validation.

## 12.2 API integration tests

- Create room succeeds.
- Invalid input is rejected.
- Join using a valid invite succeeds.
- Invalid/expired invite fails.
- Third participant is rejected.
- Host can end; guest cannot.
- Leave is idempotent.
- Message is persisted and returned in history.
- Sender identity cannot be spoofed by request body.
- Room metadata does not expose capability hashes.

## 12.3 Socket.IO integration tests

- Unauthorized socket cannot join a room.
- Valid host and guest can join.
- Offer/answer reaches only the intended peer.
- ICE candidates relay to the intended peer.
- Arbitrary room-target events are rejected.
- Chat event is persisted before broadcast.
- Disconnect/reconnect does not create duplicate participant records.
- Host end is broadcast and blocks future signaling.

## 12.4 Browser end-to-end tests

Use two independent browser contexts or two devices. Where automated browser media testing is used, use documented fake media devices only for deterministic test runs; also perform a real-device manual test.

Test:

1. Host opens landing page and creates a room.
2. Host gets a valid invitation link.
3. Guest opens the invitation in a separate browser context.
4. Both join and see local/remote video.
5. Both hear audio.
6. Mic mute/unmute works.
7. Camera off/on works.
8. Chat message sent by one side appears on the other and persists after reload.
9. Guest leaves; host sees the state.
10. Host ends; guest receives ended state.
11. Invalid/expired invite produces safe error.
12. Permission denied/no-device flows do not crash.
13. Simulated socket loss shows reconnecting and recovers when restored.

## 12.5 Manual real-network test

At least once before submission:

- Test on two physical devices.
- Use separate network paths when possible (for example Wi-Fi and mobile data).
- Verify TURN relay fallback, not only direct STUN connectivity.
- Test browser permission denial and camera/mic device removal.
- Test closing one tab and reconnecting.
- Verify public HTTPS URL works from a different network.

## 12.6 Proposed acceptance criteria

These are implementation acceptance targets, not claims about current behavior:

- A host creates a room and shares a link successfully.
- Exactly one guest can join; a third active participant is rejected.
- Two participants can exchange live audio and video on supported browsers.
- Mic/camera controls affect the local media tracks and visible state.
- A participant remains represented as a tile/placeholder if camera is off or video is temporarily absent.
- Chat history persists in MongoDB and can be loaded after refresh.
- Participant join/leave timestamps are persisted.
- Host-only end action is enforced server-side.
- Common errors are presented clearly without leaking secrets.
- Temporary socket interruption is recovered or surfaced as a clear failure state.
- All tests relevant to the implemented features pass.
- Public deployment works over HTTPS with the necessary signaling, database, and ICE/TURN configuration.

Do not report a test as passed unless it was actually run. Distinguish unit-test success, automated browser simulation, and manual real-device verification.

---

# 13. Deployment design

## 13.1 Chosen topology: Cloudflare Workers + Render + MongoDB

- **Frontend — Cloudflare Workers (`vinext`):**
  - Scaffold new Next.js-on-Workers projects with **`vinext`** (`create-vinext-app`, Cloudflare target) rather than OpenNext (`@opennextjs/cloudflare` is only a fallback if a specific compatibility blocker arises).
  - Keep `compatibilityDate` in `cloudflare.config.ts` current (set to the project creation date) and enable **both** logs and traces in `observability` (structured JSON logs + sampling) before production deploys. Run `cf workers types` whenever bindings change. Use `cf` CLI (not Wrangler) for this project unless a Wrangler config is explicitly adopted.
  - Configure only non-secret public origins (`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SOCKET_URL`) pointing at the Render backend origin. Never put `MONGODB_URI`, signing secrets, or TURN credentials in Worker public vars or client bundles.
  - Reference: [Cloudflare Workers Next.js guide](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/index.md) and [vinext](https://github.com/cloudflare/vinext).
- **Backend — Render Web Service (Express + Socket.IO):**
  - Define the service in `render.yaml` as a long-running Node.js Web Service supporting HTTPS/WSS (`healthCheckPath: /api/v1/health`, binding to `process.env.PORT`).
  - **Free-tier spin-down warning:** Render **free** Web Services automatically spin down after **15 minutes of inactivity** and take ~1 minute to cold-start, which drops active Socket.IO connections and delays first requests. Wake the service ahead of any live walkthrough, or use a paid always-on instance—never claim zero cold starts on the free tier.
  - Do not try to host the stateful Socket.IO signaling server on a stateless frontend-only host.
- **Database — MongoDB (Docker local + production options):**
  - **Local development:** Run MongoDB via `docker-compose.yml` using a pinned major image tag (e.g. `mongo:8` or `mongo:7`, not floating `latest`), bound to `127.0.0.1:27017` only, with authentication enabled (`MONGO_INITDB_ROOT_USERNAME` / `MONGO_INITDB_ROOT_PASSWORD`), a named persistent volume mounted at `/data/db`, and a container healthcheck.
  - **Production Option A — Docker MongoDB on Render (paid):** Run MongoDB as a **Render Private Service** (internal Render private network only, same region as the Web Service, not publicly exposed) with a **paid Persistent Disk** mounted at `/data/db`. **Do not** run MongoDB on a free Render Web Service—free instances have ephemeral disks and spin down after 15 minutes.
  - **Production Option B — MongoDB Atlas (free-tier friendly):** Keep Docker Compose for local development and point Render's `MONGODB_URI` to an Atlas cluster (TLS, authentication, backups, restricted network access).
  - Document whichever production MongoDB option is actually deployed in the README and `docs/decisions.md`.
- **WebRTC / STUN / TURN:**
  - Audio/video media flows directly between browsers over ICE (not through Cloudflare Workers or Render HTTP).
  - Configure STUN plus a reachable TURN relay (self-hosted `coturn` or a disclosed managed TURN provider) in Render server-only env vars (`STUN_URLS`, `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`), delivered via `POST /api/v1/meetings/:roomId/join`.

## 13.2 Cross-origin design (Cloudflare ↔ Render)

Because the Cloudflare Workers frontend (`https://<worker-domain>`) and Render backend (`https://<render-service>.onrender.com`) are **separate origins**:

- Set `WEB_ORIGIN` on Render to the exact Cloudflare Worker origin (and custom domain if added); never use wildcard `*` CORS in production.
- Authenticate post-join REST calls with `Authorization: Bearer <participantSessionToken>` (stored in `sessionStorage` or memory, cleared on leave/end) rather than relying on cross-site third-party cookies.
- Pass the short-lived `socketToken` in the Socket.IO `auth` handshake over WSS.
- Keep `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL` pointing to the Render HTTPS origin.
- If a reverse proxy / custom domain later unifies both under one origin, same-origin `HttpOnly` cookies can be adopted cleanly.

## 13.3 Production checks

- Cloudflare Worker HTTPS certificate valid; observability logs and traces enabled; `compatibilityDate` current.
- Render Web Service HTTPS/WSS handshake succeeds; `/api/v1/health` passes; spin-down behavior accounted for (or always-on plan active).
- WebRTC candidate connectivity works from a second network.
- TURN is reachable and credentials valid (no placeholder values).
- MongoDB uses persistent storage (Render Persistent Disk on Private Service or Atlas — never an ephemeral container disk), authentication, and no unauthenticated public `27017` exposure.
- Environment secrets configured in Cloudflare/Render dashboards only (never committed to Git).
- Exact `WEB_ORIGIN` CORS allowlist verified against the live Cloudflare origin; cross-origin Bearer auth and Socket.IO handshake succeed.
- Server logs do not contain secrets, raw tokens, SDP, or raw ICE candidates.
- Re-deploy/restart does not corrupt or wipe persistent meeting history.

---

# 14. Future scaling notes requested by the employer

These are brief architectural explanations for the README and demo, not MVP implementation tasks.

## 14.1 AI transcription and summaries

Future design:

1. Introduce an explicit participant/host consent flow.
2. Capture authorized audio using a media architecture that can provide server-side audio access. In a future group-call version, an SFU can simplify receiving each participant's audio track independently.
3. Send audio to a speech-to-text worker through an internal queue or streaming pipeline.
4. Associate transcript segments with participant ID, timestamps, and final/interim state.
5. Persist final transcript segments only; do not save every interim revision as a duplicate.
6. Generate meeting summary/action items asynchronously from the approved transcript.
7. Apply room permissions and retention to transcript and summary data.

The 1:1 P2P MVP should not pretend that the backend can access media merely because signaling flows through Socket.IO. Media is peer-to-peer unless a participant explicitly sends it to a processing service or the future architecture uses a media server/SFU/recorder.

## 14.2 Temporary recordings with automatic deletion

Future design:

- Store recordings in private object storage, not in MongoDB documents.
- Save metadata including meeting ID, object key, consent status, createdAt, and `expiresAt`.
- Use a scheduled/background worker to delete the object itself after expiry and then mark/delete metadata.
- Use MongoDB TTL only for metadata cleanup when appropriate; TTL index expiration is asynchronous and does not delete external object files.
- Provide access checks and a visible recording indicator/consent process.
- Log deletion result without storing the recording content in logs.

## 14.3 Contact-detail sharing monitoring

Future design:

- Define exactly which data types are in scope (email addresses, phone numbers, external handles, or other configured values) with the employer.
- Run a rule-based detector on chat message content before persistence or through an asynchronous moderation worker, depending on policy.
- Store minimal moderation event metadata rather than duplicating message content.
- Make any notification/admin visibility policy explicit and role-restricted.
- Provide false-positive handling and avoid silently blocking normal conversation without a defined policy.
- Do not present this feature as implemented in the MVP.

## 14.4 How to scale beyond 1:1

The current P2P design is appropriate for exactly two participants. It is not the correct design for a large group call because each peer would need to send media to multiple peers, increasing upstream bandwidth and connection complexity. For future group meetings, evaluate an SFU such as self-hosted LiveKit or another media server, with load testing, TURN, recording/egress, and regional media deployment. Keep signaling and room APIs behind interfaces so the media provider can change without rewriting the product UI.

---

# 15. Delivery phases and gates

Every phase is a separate, reviewable unit. Antigravity must not move to the next phase without explicit approval.

## Phase 0 — Repository audit and implementation plan (read-only)

**Build:** Nothing. Inspect repository, dependencies, routes, database, deployment, tests, and existing features.  
**Why:** Avoid duplicate scaffolding, destructive rewrites, and incompatible assumptions.  
**Files:** No files may be modified.  
**Acceptance:** Audit report identifies existing code, gaps, proposed files, risks, and whether this is a greenfield or extension project.  
**Gate:** Human approval.

## Phase 1 — Safe project foundation

**Build:** Only missing baseline configuration: frontend, backend, TypeScript, scripts, health endpoint, Mongo connection, environment validation, lint/test setup.  
**Why:** Create a repeatable local development environment.  
**Acceptance:** Frontend and backend start; health endpoint responds; Mongo connection success/failure is handled; `.env.example` exists; no secrets committed.  
**Gate:** Build, lint, typecheck, basic tests pass.

## Phase 2 — Room lifecycle and secure invitation

**Build:** Meeting model, create room, invite capability, room metadata, join validation, participant model, max-two enforcement, leave/end transitions.  
**Why:** Secure room lifecycle must exist before media negotiation.  
**Acceptance:** Host creates room, guest joins, third person receives `ROOM_FULL`, invalid/expired token is rejected, only host can end.  
**Gate:** API integration tests pass.

## Phase 3 — Socket.IO signaling

**Build:** Authenticated socket connection, room membership, ready events, SDP offer/answer, ICE relay, target validation, acknowledgement/error protocol.  
**Why:** WebRTC needs a signaling path; Socket.IO does not carry media.  
**Acceptance:** Two browser clients negotiate a peer connection; unauthorized sockets/events are rejected.  
**Gate:** Socket integration tests pass; no arbitrary room relay.

## Phase 4 — WebRTC media and meeting UI

**Build:** Pre-join media preview, local stream, remote track rendering, mic/camera toggle, participant tiles, leave/end and full cleanup.  
**Why:** This is the core user-facing requirement.  
**Acceptance:** Two devices see/hear one another; disabled camera shows placeholder; tracks and peer connections are cleaned on exit.  
**Gate:** Real-device test on supported browsers.

## Phase 5 — Chat and persistence

**Build:** Chat UI, REST history, Socket.IO live delivery, Mongo persistence, participant timeline, idempotency.  
**Why:** The assessment explicitly asks for chat history and meeting/participant persistence.  
**Acceptance:** Message appears on both clients, is saved once, and reload retrieves it; join/leave events persist.  
**Gate:** API/socket integration tests pass.

## Phase 6 — Recovery, validation, and security hardening

**Build:** Device errors, network status, reconnect policy, ICE recovery, room expiry handling, rate limits, CORS, security headers, token protections, input validation, log hygiene.  
**Why:** Reliability and safe public access are required for a public demonstration.  
**Acceptance:** Common failure matrix is tested; no secret/token leakage; third participant and unauthorized host action are blocked.  
**Gate:** Automated tests plus real-network manual test.

## Phase 7 — Deployment, documentation, and submission

**Build:** Public deployment, configured MongoDB/TURN, README, architecture decision records, demo script, submission checklist.  
**Why:** The employer asks for a live URL, GitHub repo and 5–7 minute video.  
**Acceptance:** Public URL works from another network; 2-person call is demonstrated; README explains setup and trade-offs; GitHub repo is complete; 5–7 minute walkthrough is recorded.  
**Gate:** Final checklist signed off.

---

# 16. Suggested 72-hour execution schedule

The screenshot visibly says the assignment is due 72 hours after receipt, but does not show the full deadline text or the exact receipt time. Confirm the original email. The following is a planning allocation, not a promise that every deployment will fit this schedule.

| Elapsed time | Focus | Must-have output |
|---|---|---|
| 0–3 hours | Audit, architecture, initialization | Running skeleton and decisions |
| 3–10 hours | Room lifecycle and invitation | Host creates, guest joins securely |
| 10–20 hours | Signaling and WebRTC negotiation | Two clients connect |
| 20–30 hours | Media controls and UI | Camera, mic, remote video/audio |
| 30–38 hours | MongoDB and chat | Meeting, participants, chat persist |
| 38–48 hours | Recovery/security | Error handling and reconnect tests |
| 48–58 hours | Public deployment/TURN | Live URL works from external network |
| 58–66 hours | Regression tests and README | Reproducible setup and verified behavior |
| 66–72 hours | Demo video and final submission | Live URL, GitHub repo, 5–7 min video |

If time is short, cut cosmetic polish and future-scope features before cutting working two-device video, persistent history, recovery, or deployment verification.

---

# 17. Submission checklist

## Live application

- [ ] Public HTTPS URL works.
- [ ] Host can create meeting.
- [ ] Invitation link can be copied/shared.
- [ ] Guest can join from separate browser/device.
- [ ] Both users can see and hear each other.
- [ ] Mic and camera controls work.
- [ ] Leave and host-end controls work.
- [ ] Chat is real-time and persisted.
- [ ] Meeting and participant history is stored in MongoDB.
- [ ] Invalid/expired invitation and room-full behavior works.
- [ ] Reconnection and common errors are demonstrated.
- [ ] TURN fallback is verified from a restrictive/separate network if configured.

## GitHub repository

- [ ] Source code committed.
- [ ] README with overview, architecture, stack, setup, environment, scripts, deployment and known limitations.
- [ ] `.env.example` present; real `.env` and secrets absent.
- [ ] No unused experimental code or fake production features.
- [ ] Tests and test commands documented.
- [ ] Architecture diagram included.

## 5–7 minute video

Suggested timing:

| Time | Content |
|---|---|
| 0:00–0:40 | Problem, product scope, architecture |
| 0:40–1:30 | Create room and copy invitation |
| 1:30–2:30 | Join from a second browser/device |
| 2:30–3:30 | Audio/video, mic/camera, leave/end |
| 3:30–4:20 | Real-time chat and persisted history |
| 4:20–5:10 | Disconnection/recovery or error scenario |
| 5:10–6:10 | MongoDB data and code/architecture decisions |
| 6:10–7:00 | Future transcription, auto-delete recordings, contact-detail monitoring |

Show a real working demo. Do not spend the full video reading code or slides.

---

# 18. Engineering decision record template

For meaningful choices, add a short record under `docs/decisions/`:

```md
# ADR-001: Use WebRTC P2P for 1:1 calls

## Status
Accepted / Proposed / Superseded

## Context
The assessment requires one-to-one video communication only.

## Decision
Use browser RTCPeerConnection for media and Socket.IO for signaling.

## Alternatives
- Managed video API
- Self-hosted SFU
- WebRTC P2P

## Consequences
- Simple 1:1 architecture and lower infrastructure complexity.
- Requires correct STUN/TURN configuration.
- Not suitable as-is for large group calls.
- Future group calls may require an SFU.
```

Record at least:

- P2P vs SFU decision.
- Signaling transport decision.
- MongoDB model and retention decision.
- TURN deployment decision.
- Authentication/guest-capability decision.
- Hosting topology decision.

---

# 19. Definition of project complete

The project is complete only when all of the following are true:

1. The 1:1 room flow works from creation through invitation, joining, media, chat, leave, and host end.
2. Meetings, participant history, and chat history persist in MongoDB.
3. Common permission, device, network, and room errors have safe user-facing behavior.
4. A real public HTTPS deployment has been verified from an external network.
5. Tests have been run and actual results documented.
6. GitHub repository and README are ready for review.
7. A 5–7 minute video demonstrates a real call and explains architecture decisions.
8. Future-scaling requirements are documented honestly as design notes, not misrepresented as implemented features.

**Do not mark a phase complete because the UI looks finished. Mark it complete only after its acceptance criteria and tests are verified.**

---

# 20. Technical references

Use official documentation as the implementation source of truth. Verify API syntax against the versions in the actual repository.

- [WebRTC.org — Getting started with peer connections](https://webrtc.org/getting-started/peer-connections)
- [MDN — RTCPeerConnection](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection)
- [MDN — Signaling and video calling](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling)
- [MDN — Perfect negotiation](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation)
- [MDN — WebRTC protocols: ICE, STUN, TURN, SDP](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Protocols)
- [Socket.IO v4 documentation](https://socket.io/docs/v4/)
- [Socket.IO — Rooms](https://socket.io/docs/v4/rooms/)
- [MongoDB — Indexes](https://www.mongodb.com/docs/manual/indexes/)
- [MongoDB — TTL indexes](https://www.mongodb.com/docs/manual/core/index-ttl/)
- [Next.js — Environment variables](https://nextjs.org/docs/app/guides/environment-variables)

---

**Final instruction to the implementation agent:** Build the smallest complete product that satisfies this PRD. Inspect before editing. Preserve existing working code. Implement one approved phase at a time. Test each phase. Explain changed files and decisions. Never claim a feature, test, deployment, or recovery path works unless it has been verified.
