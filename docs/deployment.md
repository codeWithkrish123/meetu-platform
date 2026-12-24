# Production Deployment & Verification Guide

Target topology:
- **Frontend:** Next.js (`vinext` + `cf`) on **Cloudflare Workers** (`apps/web`)
- **Backend:** Express 5 + Socket.IO + Mongoose on a **Render Web Service** (`apps/api`, `render.yaml`)
- **Database:** **MongoDB Atlas** (free-tier friendly) **or** **Render Private Service (Docker `mongo:8.0` + paid Persistent Disk)**
- **NAT traversal:** Public STUN + reachable **TURN** server (`infra/coturn/` or disclosed managed TURN)

> **Important:** Do **not** deploy with placeholder TURN credentials (`replace-me`), do **not** run MongoDB on a free Render Web Service ephemeral disk, and do **not** claim public deployment passes until two separate external devices complete a call over the public HTTPS URL.

---

## 1. Current Pre-Deployment Blockers (Recorded 2026-12-24)

| Prerequisite | Current Status | Action Required |
|---|---|---|
| Git / GitHub repository | `.git` not initialized yet | `git init`, verify `.env` is ignored (`git status`), commit, and push to GitHub |
| Production MongoDB (`MONGODB_URI`) | Local Docker MongoDB only | Provision MongoDB Atlas (M0+ with TLS & IP/auth) or paid Render Private Service + Persistent Disk |
| Public TURN relay (`TURN_*`) | Empty in local `.env` | Provision `coturn` VM or managed TURN provider and configure `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` |
| Cloudflare CLI auth (`cf`) | MCP logged in; `cf auth whoami` logged out | Run `npx cf auth login` (or configure Cloudflare Workers Builds GitHub integration / `CLOUDFLARE_API_TOKEN`) |
| Render workspace | Authenticated (`MPLADS`) | Connect pushed GitHub repo via Render Blueprint (`render.yaml`) |

---

## 2. Production Environment Checklist

### Render Web Service (`meetu-api`, server-only secrets)
Set these in the Render dashboard (never commit real values):

| Variable | Example / Requirement |
|---|---|
| `NODE_ENV` | `production` |
| `WEB_ORIGIN` | Exact Cloudflare Worker HTTPS origin, e.g. `https://meetu-web.<subdomain>.workers.dev` (no `*`, no trailing path) |
| `PUBLIC_API_URL` | Render HTTPS origin, e.g. `https://meetu-api.onrender.com` |
| `MONGODB_URI` | Atlas `mongodb+srv://...` URI or Render Private Service URI |
| `SESSION_SIGNING_SECRET` | `32+` char random secret (not starting with `replace-with-`) |
| `TOKEN_HASH_PEPPER` | Distinct `32+` char random secret (not starting with `replace-with-`) |
| `STUN_URLS` | e.g. `stun:stun.cloudflare.com:3478` |
| `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` | Recommended: Cloudflare Realtime TURN key (`npx cf realtime turn keys create`) for ephemeral credentials |
| `CLOUDFLARE_TURN_TTL_SECONDS` | `3600` (ephemeral credential lifetime in seconds) |
| `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | Optional fallback if using self-hosted `coturn` or another TURN provider instead of Cloudflare Realtime TURN |
| `INVITE_TTL_MINUTES` | `60` |
| `ROOM_MAX_PARTICIPANTS` | `2` |
| `RECONNECT_GRACE_SECONDS` | `45` |
| `CHAT_MAX_LENGTH` | `2000` |

### Cloudflare Workers (`meetu-web`, non-secret public origins only)
Set as build/runtime vars in Cloudflare (never put `MONGODB_URI`, peppers, or TURN passwords here):

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | `https://meetu-api.onrender.com` |
| `NEXT_PUBLIC_SOCKET_URL` | `https://meetu-api.onrender.com` |

---

## 3. Step-by-Step Deployment

### Step A — Push to GitHub
1. Initialize Git and confirm `.env` is **not** staged:
   ```powershell
   git init
   git status
   ```
2. Commit and push to GitHub.

### Step B — Provision Production MongoDB
- **Option 1 (Free-tier friendly — MongoDB Atlas):** Create an Atlas cluster, create a database user with strong password, enable TLS, restrict network access (Render outbound IPs or temporary demo CIDR while testing), and copy the `mongodb+srv://` URI into Render's `MONGODB_URI`.
- **Option 2 (All-Docker on Render — paid):** Create a Render **Private Service** running `mongo:8.0` with a **Persistent Disk** mounted at `/data/db`, enable authentication, and reference its internal `mongodb://` host in Render's `MONGODB_URI`. Never expose `27017` publicly without authentication and network restrictions.

### Step C — Deploy Backend to Render (`render.yaml`)
1. In Render (`MPLADS` workspace), create a Blueprint / Web Service from the GitHub repo using `render.yaml`.
2. Fill in all `sync: false` environment variables above.
3. Verify `GET https://<render-service>.onrender.com/api/v1/health` returns `200` and `GET .../api/v1/ready` returns `200` (`database: "connected"`).
4. **Free-tier spin-down note:** Render free Web Services sleep after **15 minutes of inactivity** (~1 minute cold start, dropping live Socket.IO connections). Wake the service before a demo or upgrade to a paid always-on instance.

### Step D — Deploy Frontend to Cloudflare Workers (`apps/web`)
1. Ensure `apps/web/cloudflare.config.ts` has current `compatibilityDate` and `observability` (`enabled: true`, `redactQueryString: true`, `logs.enabled: true`, `traces.enabled: true`).
2. **Recommended (Linux CI via GitHub Actions — `.github/workflows/deploy-web.yml`):**
   - In GitHub repository **Settings → Secrets and variables → Actions**:
     - Variable `NEXT_PUBLIC_API_URL` = `https://<render-service>.onrender.com`
     - Variable `NEXT_PUBLIC_SOCKET_URL` = `https://<render-service>.onrender.com`
     - Secret `CLOUDFLARE_API_TOKEN` = Cloudflare API Token with Workers Scripts Edit permission
     - Secret `CLOUDFLARE_ACCOUNT_ID` = your Cloudflare Account ID
   - Push to `main` (or trigger **Verify & Deploy Web** via `workflow_dispatch`).
3. Confirm the deployed Worker URL matches `WEB_ORIGIN` on Render.

---

## 4. Post-Deploy Smoke Verification Checklist

- [ ] `GET https://<api>/api/v1/health` → `200`
- [ ] `GET https://<api>/api/v1/ready` → `200` (`database: "connected"`)
- [ ] Open `https://<web>` from two separate networks (e.g. laptop on Wi-Fi + phone on cellular data)
- [ ] Host creates room, copies invite URL, joins with camera/mic preview
- [ ] Guest opens invite link (`?token=` stripped from URL), joins, exchanges live audio/video (verify TURN relay works)
- [ ] Toggle mute/camera-off (tile remains visible), exchange chat messages, reload guest tab (`F5`) and verify history + P2P recovery
- [ ] Confirm 3rd participant receives `ROOM_FULL`, guest cannot call `/end`, and host `End meeting` closes both sessions
