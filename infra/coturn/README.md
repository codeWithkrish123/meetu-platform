# Self-Hosted TURN Server (`coturn`) Reference

Public WebRTC calls across symmetric NATs, cellular networks, or restrictive firewalls require a **TURN relay** in addition to STUN.

## Files
- `turnserver.conf.example` — starter configuration template (replace realm, IPs, and secret before running).

## Quick Notes
1. Open firewall ports:
   - `3478/udp` and `3478/tcp` (STUN / TURN)
   - `5349/tcp` (TURNS over TLS, recommended when TLS certs are configured)
   - Ephemeral UDP relay port range (e.g. `49152-65535/udp`, or narrower range if preferred)
2. Never use placeholder credentials in production.
3. Configure `TURN_URL`, `TURN_USERNAME`, and `TURN_CREDENTIAL` in Render's server-only environment variables (never in `NEXT_PUBLIC_*`).
4. If using a managed TURN provider instead of self-hosted `coturn`, disclose the provider in the root `README.md`.
