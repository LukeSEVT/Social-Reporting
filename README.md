# Signalnote

A private reporting workspace for Instagram Business/Creator accounts, LinkedIn Company Pages and YouTube Shorts. Explore the fictional **Forma Studio** workspace without credentials, or create a brand under **Connections** and authorize accounts you manage. A profile link is not a substitute for provider consent.

## Run locally

Use Node.js 22 or later. Run `npm ci`, then `npm run dev`. Open `http://localhost:3000`. Without `DATABASE_URL`, the server applies the SQL migrations to in-memory PGlite; restarting clears local brands. The local identity is simulated. A private deployment uses the host’s verified identity and Postgres.

`npm test` exercises date-window calculations, provider HTTP fixtures, OAuth selection, tenant isolation, retry behavior, storage and disconnect. `npm run build` builds Next.js and applies pending migrations when a database is configured.

## Reading the dashboard

- Select **7**, **30** or **90** days. Click a channel card to change the trend and content list. The dashed line is the preceding equal-length period. Click its legend entry to hide it.
- Instagram and YouTube show views; LinkedIn shows organic post impressions. These are not interchangeable. The chart’s metric selector shows additional measurements the account actually returned. Daily reach is not a unique audience across the whole period.
- Missing dates leave gaps. An incomplete period has no official total; a missing or zero baseline has no percentage change. The latest complete reporting date may differ across platforms.
- A post published before the selected period can still rank if the provider reports activity earned during it. A separate **lifetime** section lists snapshots for posts published in the window; these numbers are never attributed to the selected period. Click a row to inspect the post, or export the workspace as CSV.
- Disconnecting removes that connection’s stored credentials and imported data. To revoke the provider grant itself, remove the app in the provider’s settings.

## Connect a real account

### Sign in with Zernio

Open a real brand (not the sample), select **Connections → Connect account → Sign in with Zernio**, and authorize Signalnote on Zernio’s site. Continue in the same window to authorize the social account you manage. If Zernio displays a “continue to Signalnote” screen, follow it to finish importing. Popup blockers fall back to the current tab. The [Instagram connection shortcut](https://signalnote.apps.grok.bot/?link=instagram#connections) opens the connection dialog in a selected real workspace.

The Zernio login authorizes the Signalnote viewer, not every user of the app. Each brand gets its own Zernio profile. Signalnote never asks for a Zernio password or a social password. This route does not require the owner to register a Meta app. Zernio’s own account limits and any costs apply; Signalnote does not select a paid plan. See [Zernio authentication](https://zernio.com/auth.md) and [hosted account connection](https://docs.zernio.com/connect/get-connect-url).

If Zernio restricts API writes for a workspace without billing, connect Instagram in Zernio’s own dashboard, then choose **Find accounts linked in Zernio** in Signalnote and import the account. The selected Zernio profile is bound to the Signalnote brand. Disconnecting an imported account removes only its Signalnote link; it does not delete the pre-existing Zernio account. Hosted sign-in supports Instagram professional accounts and LinkedIn Company Pages. Shorts-specific reports still use the direct YouTube connector: Zernio’s channel totals cannot distinguish Shorts from other videos.

### Direct platform integrations

The existing direct integrations remain available. Deploy privately before connecting client accounts. The hosted app needs a persistent Postgres database (declared by `migrations/`) and its generated Cursor identity helper. Set one stable, high-entropy `SOCIAL_TOKEN_KEY` for the direct integrations’ encrypted provider credentials. Changing it without migrating existing tokens requires reconnecting those accounts.

Register each callback as **`https://<app-host>/api/oauth/<platform>/callback`**, using `instagram`, `linkedin` or `youtube` for the platform. Configure each connector independently:

1. **Instagram:** use an Instagram Login app with `instagram_business_basic` and `instagram_business_manage_insights`. Set `INSTAGRAM_CLIENT_ID` and `INSTAGRAM_CLIENT_SECRET`. Start with a professional test account; apply for Advanced Access before onboarding external clients. [Meta insights](https://developers.facebook.com/blog/post/2025/03/24/user-and-media-insights-on-instagram-api-with-instagram-login/)
2. **LinkedIn:** associate the developer app with your company and request the [Community Management API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview) Development tier. Request `rw_organization_admin` and `r_organization_social`, register the callback and configure `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`. A Company Page administrator must authorize access. Request Standard tier for production client reporting. App review and approval take place in the owner's developer account; they are not automatic.
3. **YouTube:** enable the YouTube Data API v3 and YouTube Analytics API in the Google project, configure the OAuth consent screen and web client, and set `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET`. Authorize a channel owner. Follow Google’s verification process when moving beyond test users. [Channel reports](https://developers.google.com/youtube/analytics/channel_reports)

`vercel.json` declares a daily refresh at 05:15 UTC. The scheduler must invoke `GET /api/cron/refresh` with `Authorization: Bearer <CRON_SECRET>`; configure an equivalent authenticated job if the host does not consume Vercel cron declarations. Manual refresh is also available on Connections. Provider quotas, token expiry, API review, history limits and data lag affect what is available. The first import for a large channel can exceed a host's request deadline; do not infer completeness from a failed sync.

## Verify before onboarding clients

On each authorized test account, compare a completed 7-day window against Instagram Insights, LinkedIn Page organic content analytics or YouTube Studio filtered to Shorts. Match the dates, time zone and metric definition. Confirm a known post opens the correct original, inspect an older Short that received recent views, and compare the previous period. Repeat for 30/90 days and check that absent history is labeled, not reconstructed. The automated fixtures do not establish parity with any real account.
