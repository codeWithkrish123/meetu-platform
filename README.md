# Meetu — One-to-One Real-Time Video Platform

A focused, reliable 1:1 real-time video communication web application built for the internship engineering assessment. One host creates an unguessable room, shares a single-guest invitation link, connects peer-to-peer over WebRTC (`RTCPeerConnection`), exchanges persistent chat in MongoDB, and recovers cleanly from common device and network interruptions.

- **Frontend:** Next.js App Router via [`vinext`](https://github.com/cloudflare/vinext) + `cf` CLI, targeting **Cloudflare Workers** (`apps/web`).
- **Backend:** Node.js + Express 5 + Socket.IO + Mongoose + Zod, targeting a **Render Web Service** (`apps/api`, `render.yaml`).
- **Database:** **MongoDB 8.0** via Docker Compose locally (`docker-compose.yml`); **MongoDB Atlas** or **Render Private Service + Persistent Disk** in production.
- **Current status:** Codebase, `43/43` automated tests, Metered TURN credential lifecycle (`24h` expiry, `12h` rotation, usage tracking), Cloudflare Worker (`https://meetu-web.k2518694.workers.dev`), Render API (`https://meetu-api.onrender.com`), MongoDB Atlas, and cross-origin HTTPS/WSS + `turns:` ICE delivery are all live and verified; only the manual external two-device call test & demo video recording remain (see [docs/phase-status.md](docs/phase-status.md) and [docs/deployment.md](docs/deployment.md)).

---

## Features (MVP)

- **Room lifecycle & unguessable invites:** Create meeting rooms (`WAITING → ACTIVE → ENDED | EXPIRED`), share high-entropy invite URLs (`history.replaceState` strips `?token=` on load), and enforce the 2-active-participant cap atomically server-side (`ROOM_FULL`).
- **Pre-join device check:** Camera/mic preview, mic/cam toggles, device selector, friendly permission/hardware error mapping, and automatic audio-only/video-only fallback.
- **1:1 WebRTC audio/video:** Direct browser-to-browser media with deterministic Perfect Negotiation (`GUEST` polite, `HOST` impolite), early ICE candidate queuing, `restartIce()` recovery, visible camera-off/waiting placeholders, mid-call unplug handling, leave, and host-only `End meeting`.
- **Persistent chat & participant history:** Chronological MongoDB chat (`chatMessages`) with idempotency keys, cursor pagination (`before`, `limit <= 100`), real-time `chat:new` broadcast strictly after DB persistence, and join/leave timestamps (`participants`).
- **Security & rate limiting:** Peppered HMAC-SHA256 capability hashes, signed 5-minute `socketToken`s, `Authorization: Bearer` cross-origin auth, exact `WEB_ORIGIN` CORS allowlist, `Referrer-Policy: no-referrer`, Helmet headers, `503 DATABASE_UNAVAILABLE` DB outage handling, and REST + Socket.IO sliding-window rate limits.

---

## Architecture

Full details, security boundaries, and future-scaling notes live in [docs/architecture.md](docs/architecture.md) and [docs/decisions.md](docs/decisions.md).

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

---

## Repository Layout

```text
├── apps/
│   ├── api/                 # Express 5 + Socket.IO + Mongoose backend (@meetu/api)
│   └── web/                 # Next.js (vinext) on Cloudflare Workers (@meetu/web)
├── docs/
│   ├── assessment/          # PRD, phase prompts, Mermaid source
│   ├── architecture.md      # System overview & future-scaling notes
│   ├── decisions.md         # Architecture Decision Records (ADR-001 to ADR-006)
│   ├── demo-script.md       # 5–7 minute walkthrough script
│   ├── deployment.md        # Cloudflare + Render + MongoDB + TURN guide
│   └── phase-status.md      # Phase completion and exact test logs
├── infra/
│   └── coturn/              # Self-hosted TURN template & port notes
├── docker-compose.yml       # Local MongoDB 8.0 (loopback-only, auth, volume, healthcheck)
├── render.yaml              # Render Blueprint for @meetu/api
├── eslint.config.mjs        # Shared ESLint 10 flat config
├── .env.example             # Placeholder environment variables only
└── package.json             # npm workspaces & root scripts
```

---

## Local Setup & Scripts

### Prerequisites
- **Node.js** `>= 22.18.0` and **npm** (`npm.cmd` in Windows PowerShell if `npm.ps1` policy is restricted).
- **Docker Desktop** (for local MongoDB 8.0).

### Steps
1. Copy `.env.example` to `.env` and fill in strong local values (`MONGO_INITDB_ROOT_PASSWORD` must match `MONGODB_URI`):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Start Docker MongoDB:
   ```powershell
   npm.cmd run db:up
   ```
3. Install dependencies:
   ```powershell
   npm.cmd install
   ```
4. Start the backend (`http://localhost:4000`) and frontend (`http://localhost:3000`):
   ```powershell
   npm.cmd run dev:api
   npm.cmd run dev:web
   ```
   *(Note: If Windows Application Control blocks `@rolldown/binding-win32-x64-msvc` on the host, run `apps/web` inside WSL2/Linux or Docker.)*

### Scripts

| Script | Description |
|---|---|
| `npm run db:up` / `db:down` / `db:logs` | Start, stop, or tail the local Docker MongoDB container |
| `npm run dev:api` / `dev:web` | Start Express + Socket.IO (`tsx watch`) / `vinext` Vite dev server |
| `npm run lint` | Run ESLint across workspaces |
| `npm run typecheck` | Typecheck `@meetu/api` and `@meetu/web` (runs `cf workers types`) |
| `npm run test` | Run `@meetu/api` (`tsx --test`) and `@meetu/web` (`node --test`) suites |
| `npm run build:api` / `build:web` / `build` | Compile backend / build Cloudflare Worker output |

---

## Environment Variables

See [.env.example](.env.example) for the full template. Never commit `.env` or place database/TURN/signing secrets in `NEXT_PUBLIC_*` variables.

| Variable | Side | Purpose |
|---|---|---|
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SOCKET_URL` | Web (public) | Backend origin URL (`http://localhost:4000` locally) |
| `NODE_ENV`, `PORT`, `WEB_ORIGIN`, `PUBLIC_API_URL` | API | Server runtime, exact CORS allowlist, public API URL |
| `MONGO_INITDB_ROOT_USERNAME`, `MONGO_INITDB_ROOT_PASSWORD`, `MONGO_DB_NAME`, `MONGODB_URI` | API / Docker | Local Docker MongoDB auth or production Atlas/Render URI |
| `SESSION_SIGNING_SECRET`, `TOKEN_HASH_PEPPER` | API (secret) | `32+` char random secrets for `socketToken` signing & token hashing |
| `METERED_APP_NAME`, `METERED_SECRET_KEY`, `METERED_TURN_TTL_SECONDS`, `METERED_TURN_ROTATE_SECONDS` | API (secret) | Managed Metered TURN REST credentials (`24h` expiry, `12h` overlap rotation, per-credential usage polling) |
| `STUN_URLS`, `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | API (secret) | Fallback server-delivered WebRTC ICE servers returned on `/join` |
| `INVITE_TTL_MINUTES`, `ROOM_MAX_PARTICIPANTS`, `RECONNECT_GRACE_SECONDS`, `CHAT_MAX_LENGTH` | API | Invite expiry (`60`), cap (`2`), grace (`45`), max chat chars (`2000`) |

---

## API & Realtime Summary

### Frontend Routes (`apps/web`)
- `/` — Create a meeting room or paste an invitation link
- `/meeting/[roomId]/join` — Pre-join camera/mic check, `?token=` stripping, host invite copy
- `/meeting/[roomId]` — 1:1 WebRTC call stage, persistent chat & participant history drawer
- `/meeting/[roomId]/ended` — Clean ended / left / expired state screen

### REST (`/api/v1`)
| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/v1/health` / `ready` | Public | Liveness and MongoDB readiness checks |
| `POST /api/v1/meetings` | Public | Create room (`WAITING`), return `inviteUrl` and one-time `hostToken` |
| `GET /api/v1/meetings/:roomId` | Public | Safe room metadata only (no hashes or roster) |
| `POST /api/v1/meetings/:roomId/join` | Token | `mode`: `host`, `guest`, or `reconnect` → `participantSessionToken`, `socketToken`, `iceServers` |
| `POST /api/v1/meetings/:roomId/leave` | Bearer | Idempotent departure (`LEFT`) + emits `participant:left` |
| `POST /api/v1/meetings/:roomId/end` | Bearer (`HOST`) | Idempotent host-only end (`ENDED`) + emits `meeting:ended` |
| `GET /api/v1/meetings/:roomId/ice-servers` | Bearer | Refresh server-managed WebRTC `iceServers` for active room session |
| `GET /api/v1/turn/usage` | Bearer (server monitor) | Account & per-credential Metered TURN usage (`usageInGB`) |
| `GET /api/v1/meetings/:roomId/participants` | Bearer | Safe participant roster & join/leave timestamps |
| `GET /api/v1/meetings/:roomId/messages` | Bearer | Chronological chat history (`before` cursor, `limit <= 100`) |
| `POST /api/v1/meetings/:roomId/messages` | Bearer | Persist message idempotently (`messageId`) then emit `chat:new` |

### Socket.IO Events (Signaling & room notifications only — no media bytes)
- **Auth:** `auth: { token: socketToken }` verified against HMAC signature and active MongoDB membership.
- **Events:** `room:join` → `room:joined` / `participant:joined`, `participant:state`, targeted `webrtc:offer`, `webrtc:answer`, `webrtc:ice-candidate`, `chat:new` (plus optional `chat:send`), `participant:reconnecting`, `participant:left`, `meeting:ended`, `server:error`.

---

## Testing

- **Automated tests:** `npm.cmd run test` runs `38` backend tests (`foundation`, `tokens`, `meetings`, `signaling`, `chat`, `hardening`, `meteredTurn` against live Docker MongoDB + Express + Socket.IO) and `5` frontend unit tests (`webrtc`, `media`).
- **Live local smoke checks:** Verified `http://localhost:3000` SSR routes (`200`), `http://localhost:4000/api/v1/health` & `/ready` (`200`), `STUN_URLS` in `iceServers`, real-time chat delivery, and host `meeting:ended` propagation.
- **Not yet tested:** Physical two-device call over separate external networks (Wi-Fi vs cellular + TURN relay) and deployed Cloudflare Workers + Render HTTPS/WSS smoke checks (pending cloud deployment).

---

## Known Limitations & Future Scaling

- **Demo identity model:** Uses room-scoped capability tokens (`hostToken`, `inviteToken`, `participantSessionToken`) rather than a full user account/login system (documented in [ADR-005](docs/decisions.md)).
- **Render free-tier spin-down:** Free Web Services sleep after 15 minutes of inactivity (~1 minute cold start, dropping active sockets). Wake before demos or use a paid always-on plan.
- **TURN required for restrictive NATs:** Local tests used STUN (`STUN_URLS`); configure a real TURN server (`infra/coturn/` or managed TURN) for symmetric NATs/cellular networks.
- **Future scaling (design notes only, not implemented):** AI transcription & summaries, temporary recordings with object-storage deletion workers, contact-detail sharing moderation, and SFU migration beyond 1:1 are documented in [docs/architecture.md](docs/architecture.md).

---

## Submission Checklist

- **Public Live URL:** `https://meetu-web.k2518694.workers.dev`
- **Public API URL:** `https://meetu-api.onrender.com`
- **GitHub Repository URL:** `https://github.com/codeWithkrish123/meetu-platform`
- **5–7 Minute Demo Video URL:** `<pending-recording>` (script ready in [docs/demo-script.md](docs/demo-script.md))

- [x] `lint`, `typecheck`, `build:api`, Linux `build:web`, and `43/43` automated tests passing
- [x] `.env.example` present; `.env` and real secrets excluded via `.gitignore` / `.dockerignore`
- [x] Architecture diagram, ADRs, deployment guide, and demo script documented
- [x] GitHub repository initialized and pushed (`https://github.com/codeWithkrish123/meetu-platform`)
- [x] Production MongoDB Atlas connected, Metered TURN (`turn:`/`turns:`), Render CORS, & Cloudflare Worker (`meetu-web`) verified live
- [ ] Complete manual two-device call test across separate external networks (e.g. Wi-Fi + mobile cellular)
- [ ] 5–7 minute walkthrough video recorded
