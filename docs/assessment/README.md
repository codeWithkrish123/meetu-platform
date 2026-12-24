# One-to-One Video Assessment — Implementation Pack

This pack is based on the internship assessment screenshot supplied in the conversation.

## Files

- `One_to_One_Video_Assessment_PRD.md` — product scope, architecture, data model, APIs, Socket.IO events, WebRTC lifecycle, reliability, security, tests, deployment, future-scaling notes and eight phases.
- `Antigravity_Phase_Prompts.md` — copy-ready `/plan` and `/goal` prompts for each phase plus an independent review prompt.
- `Architecture.mmd` — Mermaid architecture diagram source.

## Chosen database & hosting decisions

- **Local database:** **MongoDB on Docker Compose** (`docker-compose.yml` in Phase 1 — pinned major tag, `127.0.0.1`-only port bind, named persistent volume, auth enabled, healthcheck). Verified installed locally: Docker `29.5.2`, Docker Compose `v5.1.3`.
- **Frontend hosting:** **Cloudflare Workers** using **`vinext`** (`cf` CLI + `cloudflare.config.ts`, current `compatibilityDate`, observability logs & traces enabled).
- **Backend hosting:** **Render Web Service** (Express + Socket.IO over HTTPS/WSS, `render.yaml`, `/api/v1/health`). *Caveat:* Render free Web Services spin down after 15 minutes of inactivity (~1 min cold start, drops live sockets).
- **Production database options:**
  - *All-Docker on Render (paid):* MongoDB as a **Render Private Service** with a **paid Persistent Disk** at `/data/db` (never on a free ephemeral Web Service).
  - *Free-tier friendly:* External **MongoDB Atlas** cluster (TLS + auth + restricted network access) while keeping Docker Compose for local dev.
- **Cross-origin auth:** Because Cloudflare Workers and Render are separate origins, use exact `WEB_ORIGIN` CORS allowlist and `Authorization: Bearer <participantSessionToken>` (stored in `sessionStorage` / memory) rather than cross-site cookies.

## Workspace status & spec refinements

- `e:\Developer\Meetu-Platform` is currently empty, so this project is a **greenfield** build (Phase 0 can confirm prerequisites and layout choices before Phase 1).
- The copied docs include 5 targeted contract refinements:
  1. Server-only STUN/TURN configuration (`iceServers` returned by `/join`; no `NEXT_PUBLIC_STUN_URLS`).
  2. Explicit host, guest, and reconnect modes on `POST /api/v1/meetings/:roomId/join` with hashed `hostToken`, `inviteToken`, and `participantSessionToken`.
  3. Standardized `roomId` as the sole wire identifier (`meetingId` `ObjectId` stays internal to MongoDB).
  4. Single authoritative paths: `POST /api/v1/meetings/:roomId/end` emits `meeting:ended`, `POST /api/v1/meetings/:roomId/leave` emits `participant:left`, and `POST /api/v1/meetings/:roomId/messages` (optional `chat:send` alias using the same service) persists then emits `chat:new`.
  5. Added `docs/assessment/` and `docs/phase-status.md` to the repo layout, plus a `STUN / TURN relay` node in `Architecture.mmd`.
- **Action before locking the deadline:** confirm the full original assessment email (exact receipt timestamp and any text below the supplied screenshot).

## Recommended use

1. Review the PRD and phase prompts in `docs/assessment/`.
2. Open Antigravity in this repo.
3. Run Phase 0 with `/plan` and do not permit edits during the audit (or approve the greenfield layout and stack decisions directly).
4. Review the report; approve or adjust the plan.
5. Run exactly one `/goal` phase at a time.
6. Verify tests and real two-device behavior before marking a phase complete.

## Scope reminder

The assignment asks for 1:1 video communication. The MVP does not require multi-party meetings, channels, AI transcription, recording implementation, contact-detail moderation, billing, or a complete collaboration suite. Those are documented only as future-scaling notes where relevant.
