# Discord-native Activity setup and rollout

The Discord Activity uses the SDK's existing Discord identity, an actual running Activity instance, and an authorized-server check with optional league-role restriction. No new user accounts are created. Standalone browser rooms remain unchanged except for removing sensitive raw connection and token failure logging.

## Developer Portal
Application: 1467595700689703012
1. General Information: publish and enter the public Terms of Service and Privacy Policy URLs after they are live. Complete App Verification. Leave public discovery disabled.
2. Activities: enable Activities. URL Mappings: retain "/" to discord-meeting-app.vercel.app. Add prefix "/meeting-api" to the **existing Cloudflare Worker hostname** (without https:// or /api). Discord strips this prefix and forwards /api/discord-native/... to the worker.
3. Bot: use the application's bot token; do not send it in chat or commit it. Install this app in the EvW and test servers using its guild install link. No administrator, message-reading, or privileged Gateway intents are needed for the single-member and Activity Instance REST checks. Do not reset an existing bot token unless necessary.
4. The EvW and test server IDs are configured in wrangler.toml. No role is required unless the EvW server includes unauthorized guests who should not join meetings.

## Cloudflare Worker (existing discord-agenda-activity-worker)
Settings > Variables and Secrets:
- DISCORD_GUILD_ID and DISCORD_GUILD_IDS: already configured in wrangler.toml for EvW and its separate test server.
- DISCORD_MEMBER_ROLE_ID: optional role restriction on the EvW server only. Leave unset for server-only access.
- DISCORD_BOT_TOKEN: secret, obtained from the app's Bot page.
- DISCORD_CLIENT_SECRET: existing OAuth client secret; confirm it is configured, never print it.
- DISCORD_CLIENT_ID and HOST_USER_IDS: existing wrangler configuration. Host ID is checked only against Discord-verified identity. All access checks fail closed if configuration is missing.

The Worker must be deployed with migration v2 (new SQLite-backed Durable Object binding). The client must be deployed to the same production domain. Neither should be promoted until CI passes and required configuration is present.

## Test
- Launch the Activity in the EvW voice channel; allow Discord's identity consent prompt if shown.
- Verify another member of the authorized server joins with no username, link or code; participants in other guilds are rejected and meetings on the two allowed servers remain separate.
- Verify timer start/pause/resume/reset, agenda edit/reorder, voting, results, exports, and reconnect.
- Verify another member cannot host, duplicate ballots are rejected, and individual ballots are not returned by the API.
- Check camera visibility with Discord grid/PIP/focus layouts on desktop and mobile. The app cannot set Discord's camera arrangement.
- Confirm export before the 24-hour room expiry. Native mode does not retain personal profiles or attendance history. Standalone templates and rooms are separate; migration of old templates via import/export requires testing.
