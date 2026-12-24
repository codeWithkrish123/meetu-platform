# Architecture & Future Scaling Notes

## 1. System Overview

```mermaid
flowchart TB
  subgraph A[Host browser]
    AUI["Next.js UI (Cloudflare Workers / vinext)"]
    AM[Camera / microphone]
    APC[RTCPeerConnection]
    AS[Socket.IO client]
    AUI --> AM
    AUI --> APC
    AUI --> AS
  end
  subgraph B["Application server (Render Web Service)"]
    API[Express REST APIs]
    IO[Socket.IO signaling / chat]
    AUTH[Room capability + participant authorization]
    SVC[Meeting / participant / chat services]
    API --> AUTH
    IO --> AUTH
    AUTH --> SVC
  end
  subgraph DB["MongoDB (Docker local / Render Private or Atlas)"]
    M[(meetings)]
    P[(participants)]
    C[(chatMessages)]
    SVC --> M
    SVC --> P
    SVC --> C
  end
  subgraph G[Guest browser]
    GUI["Next.js UI (Cloudflare Workers / vinext)"]
    GM[Camera / microphone]
    GPC[RTCPeerConnection]
    GS[Socket.IO client]
    GUI --> GM
    GUI --> GPC
    GUI --> GS
  end
  subgraph NET[ICE / NAT traversal]
    TURN["STUN / TURN relay"]
  end
  AS <--> IO
  GS <--> IO
  API <--> AUI
  API <--> GUI
  APC -.-> TURN
  GPC -.-> TURN
  APC <-->|WebRTC media via ICE: direct or TURN relay| GPC
```

## 2. Core Boundaries

1. **Media vs. signaling separation:** WebRTC `RTCPeerConnection` carries encrypted peer-to-peer audio/video directly between browsers (using STUN/TURN for NAT traversal). Socket.IO carries only signaling (`webrtc:offer`, `webrtc:answer`, `webrtc:ice-candidate`, `participant:state`) and real-time room notifications (`room:joined`, `participant:joined`, `participant:reconnecting`, `participant:left`, `chat:new`, `meeting:ended`).
2. **Authoritative server state:** Room creation, capability verification, max-2 participant concurrency (`activeParticipantIds` atomic conditional updates), role derivation (`HOST` vs `GUEST`), and chat persistence happen exclusively on the Express/MongoDB backend.
3. **WebRTC negotiation & recovery:** `PeerConnectionManager` uses deterministic Perfect Negotiation (`GUEST` polite, `HOST` impolite), queues early ICE candidates until `setRemoteDescription` installs, supports `restartIce()` on `disconnected`/`failed`, falls back to audio-only/video-only if one device fails, and stops all local tracks and peer connections on teardown.
4. **Cross-origin security:** Cloudflare Workers (`app`) and Render (`api`) communicate via an exact `WEB_ORIGIN` CORS allowlist, `Authorization: Bearer <participantSessionToken>` stored in `sessionStorage`, `Referrer-Policy: no-referrer`, query-string stripping (`history.replaceState` + Cloudflare `redactQueryString: true`), and rate limiting on both REST and Socket.IO paths.

---

## 3. Future Scaling Design Notes *(Not Implemented in MVP)*

The following designs answer the employer's scaling questions and are documented strictly as future architecture plans—not implemented MVP features:

### 3.1 AI Transcription and Summaries
1. Add explicit host/participant consent before enabling transcription.
2. Move media capture from pure browser-to-browser P2P to a server-accessible path (such as an SFU or authorized client/egress audio stream) so the backend does not falsely claim access to P2P media.
3. Stream separated per-participant audio tracks to a speech-to-text worker via a job queue.
4. Persist only **final** transcript segments keyed by `meetingId`, `participantId`, and timestamps (avoid storing interim revisions).
5. Run asynchronous LLM summarization/action-item extraction after finalized transcript storage, gated by room access policies.

### 3.2 Temporary Recordings with Auto-Deletion
1. Capture composite or per-track media into **private object storage** (e.g. R2 or S3), never inside MongoDB documents.
2. Store metadata (`meetingId`, `objectKey`, consent state, `createdAt`, `expiresAt`) in MongoDB alongside a visible in-call recording indicator.
3. Run a scheduled background worker that deletes expired media objects from object storage **first**, then marks or deletes the metadata record. (A MongoDB TTL index alone deletes database rows, not external media files.)

### 3.3 Contact-Detail Sharing Monitoring
1. Agree with stakeholders on exact in-scope patterns (emails, phone numbers, external handles) and moderation policy (warn, redact, block, or notify).
2. Evaluate messages with rule-based detectors before persistence or via an async moderation worker on `chatMessages`.
3. Record minimal, role-restricted moderation event metadata with false-positive review handling rather than duplicating full message payloads or logs.

### 3.4 Scaling Beyond 1:1 Calls
- P2P mesh scales poorly past 2 participants due to `O(N)` upstream encode/bandwidth cost per peer.
- To support multi-party meetings, swap `PeerConnectionManager` behind a room/media transport abstraction to an **SFU** (e.g. self-hosted LiveKit) with regional media routing, managed TURN, and egress workers—keeping the REST/MongoDB room and chat contracts intact.
