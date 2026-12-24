# 5–7 Minute Demo Walkthrough Script

Target length: **6 minutes** (keeps room for pacing within the requested 5–7 minute window).

| Time | Section | On-Screen Action & Talking Points |
|---|---|---|
| **0:00 – 0:45** | **Scope & Architecture** | Show `Architecture.mmd` / `docs/architecture.md`. Explain the 1:1 scope: Next.js (`vinext`) on Cloudflare Workers, Express + Socket.IO on Render, MongoDB persistence, native WebRTC `RTCPeerConnection` P2P media with STUN/TURN, and why media does not flow through Socket.IO. |
| **0:45 – 1:35** | **Create Room & Invite Link** | Open `/` on Device 1 (Host). Enter title + display name, click **Create meeting**. Point out the non-sequential `roomId`, pre-join device preview, and click **Copy invite link**. Join as Host. |
| **1:35 – 2:30** | **Guest Join & Security** | Open the invite URL on Device 2 (separate browser/network). Point out `?token=` automatically stripped from the URL bar (`history.replaceState` + `no-referrer`). Join as Guest. Show both live video tiles connecting via Perfect Negotiation. |
| **2:30 – 3:25** | **Media Controls & Resilience** | Toggle microphone mute and camera off on one side—highlight that the participant tile remains visible with initials and live status badges instead of disappearing. |
| **3:25 – 4:15** | **Persistent Chat & History** | Send messages back and forth in `ChatPanel` (real-time `chat:new`). Refresh (`F5`) one tab—show `mode: "reconnect"` recovering the exact same `participantId` without `ROOM_FULL`, re-establishing WebRTC, and loading persisted chat + participant join/leave history from MongoDB. |
| **4:15 – 5:05** | **Error & Lifecycle Handling** | Briefly demonstrate a 3rd browser tab hitting `ROOM_FULL` (or an invalid invite), and show Host clicking **End meeting** (closing media tracks cleanly on both devices and blocking guest `/end`). |
| **5:05 – 5:45** | **MongoDB & Engineering Decisions** | Briefly show `meetings` (hashed capabilities, `activeParticipantIds`), `participants`, and `chatMessages` documents in MongoDB, and summarize key trade-offs (`docs/decisions.md`). |
| **5:45 – 6:30** | **Future Scaling Notes** | Walk through `docs/architecture.md` §3: AI transcription/summaries (consent + SFU/server audio capture + final-only persistence), temporary recordings with background object-deletion workers (beyond MongoDB TTL), contact-detail sharing moderation, and SFU migration for group calls. |
