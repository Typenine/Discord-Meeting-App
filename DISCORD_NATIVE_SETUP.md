# Discord-native meeting Activity: simplified setup

This implementation uses Discord's beta proxy authentication. The backend verifies signed Ed25519 headers on each request. No OAuth flow, bot token, member roles, or permanent user accounts are required for native mode.

## Discord Developer Portal (application 1467595700689703012)

1. General Information: complete verification using the published Terms of Service and Privacy Policy URLs.
2. General Information: copy the application's **Public Key** (64 hexadecimal characters). This is not a secret. Do not copy a bot token or client secret.
3. Activities > Settings: enable Proxy Authentication. If the toggle is unavailable, stop and review compatibility before deploying.
4. Activities > URL Mappings: replace the obsolete temporary tunnels with root / → discord-meeting-app.vercel.app and /meeting-api → discord-agenda-activity-worker.patrickmmcnulty62.workers.dev. Remove both obsolete /api mappings. Verify the target and path in a live request.
5. Keep public discovery disabled if desired. Configure Discord channel/activity permissions separately if only the commissioner should launch the Activity. Server-side host actions remain restricted to the configured host IDs.

## Cloudflare

Set DISCORD_PUBLIC_KEY to the public key in the existing Worker configuration. The two server IDs and host ID configuration are already in wrangler.toml. No new private credentials are needed for native mode. Deploy the Worker with its v2 migration before deploying the frontend. The standalone mode and legacy endpoint configuration remain separate.

## Test and limitations

Use the test server first. Check whether the proxy sends valid signed headers to the backend, no account prompts appear, another member can join, unauthorized server requests are rejected, participants cannot edit, duplicate ballots are rejected, and camera/grid mode works. The signed proxy payload identifies the server/channel/user but not the exact Activity instance; the SDK instance ID is a meeting selector scoped to the verified server/channel, not an authentication credential. Native rooms expire after 24 hours. Individual ballot keys are unique per poll and removed at poll close. Export league records before expiry.

Discord documents a 12-hour proxy ticket expiration. The refresh flow requires SDK authentication, so this no-OAuth implementation requires reopening the Activity if the ticket expires. Live verification is required because proxy authentication is beta.

Documentation: https://docs.discord.com/developers/activities/development-guides/multiplayer-experience#validating-proxy-request-headers
