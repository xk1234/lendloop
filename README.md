# LendLoop

LendLoop is a neighborhood tool-lending board. Visitors see available tool names and categories. Signed-in neighbors can list tools, request date ranges, approve or decline requests for their own tools, and mark loans returned. An administrator can remove listings, inspect all loans, and mark lenders trusted.

## Reviewer walkthrough

1. Open the catalog while signed out. It shows tool names and categories only.
2. Sign in with two development accounts. Add a listing as the lender, request it as the borrower and approve it as the lender. Overlapping approved bookings are rejected by Convex.
3. Open **Automation activity** on the loan to see notifications and reminder receipts. As an administrator, open **All loans**. You can retry the latest failed notification. The recovery keeps the original event ID, so a lost response cannot create another delivery record. Once a newer status exists, the earlier event stays in the history and cannot be replayed.

The outage case runs without credentials or a live n8n instance:

```sh
npm ci
npm test -- -t 'notification outage and recovery'
```

The test drives five failed deliveries, checks the admin and borrower views, and then simulates a successful write-back whose response gets lost on the way back. A second test exercises competing workers and an attempt to replay an old loan status.

## Run locally

Requirements are Node.js 24, npm, a Clerk development app, and n8n 2.49.8. Docker Compose is included for n8n. The Convex CLI can run an anonymous local backend.

1. Run `npm ci`. Create `.env.local` for your Clerk development keys. Use a [Clerk development app](https://clerk.com/docs/getting-started/quickstart) with a JWT template named `convex`. In the template, verify the token's issuer is your Clerk Frontend API URL and its audience is `convex`.
2. Run `CONVEX_AGENT_MODE=anonymous npx convex dev`. This writes the local Convex client and HTTP URLs to `.env.local`. In a second terminal from this directory, configure the JWT issuer on Convex. Keep the dev process running so the local backend stays online.

   ```sh
   CONVEX_AGENT_MODE=anonymous npx convex env set CLERK_JWT_ISSUER_DOMAIN https://your-clerk-issuer.example
   npm run dev
   ```

3. Open the app and sign in to add a listing. Sign in with a second test account to request it. In the owner account, approve or decline the request. To test the admin view, set `ADMIN_SUBJECTS` on Convex to the relevant Clerk user ID. A comma-separated list is supported. Use UTC dates when testing availability. Loan views show recent notification outcomes and reminder receipts.

### Run the workflows

Create two different random signing secrets, for example using `openssl rand -hex 32` twice. Use the same directional values on Convex and n8n. Keep them in your service configuration. `.env.example` shows the variable names. If you use a Docker env file, keep it ignored by Git.

| Location | Environment variable | Purpose |
| --- | --- | --- |
| Convex and n8n | `N8N_OUTBOUND_SECRET` | Convex signs request events; n8n verifies them. |
| Convex and n8n | `N8N_INBOUND_SECRET` | n8n signs overdue lookups and acknowledgements; Convex verifies them. |
| Convex | `N8N_REQUEST_WEBHOOK` | Public or local n8n production webhook URL. With local Convex and Docker Compose, use `http://127.0.0.1:5678/webhook/lendloop-request`. |
| n8n | `CONVEX_SITE_URL` | Convex HTTP actions URL. The Compose variable `N8N_CONVEX_SITE_URL` defaults to `http://host.docker.internal:3211` on macOS. |
| Convex | `CLERK_JWT_ISSUER_DOMAIN`, `ADMIN_SUBJECTS` | Clerk JWT verification and an optional administrator allowlist. |

Start n8n with `docker compose --env-file .env.n8n up -d` and open `http://localhost:5678`. Import and publish [request notifications](n8n/request-notification.json) and [overdue reminders](n8n/overdue-reminders.json). Convex checks its notification outbox once per minute. The reminder workflow runs daily at 08:00 UTC. For a manual reminder test, start the editor’s **Run on demand** trigger with an approved loan whose end date has passed. Workflow success records can be checked in Convex's `events` and `reminders` tables. Failed runs appear in n8n Executions and notification failures also appear in Convex's logs, the outbox and the loan activity. Admin retries are recorded with the actor, timestamp and lifetime attempt count.

These exports use logged mock notifications, so a run sends no email or messages. HTTP steps retry transient failures. Convex records one delivery acknowledgement per event and one reminder per loan and UTC day. The request outbox retries independently with backoff and records terminal failure. Node code uses the built-in crypto module. The included local n8n is a dedicated, loopback-only instance with environment access enabled for node expressions.

## Architecture and data protection

- Clerk issues identities. Convex verifies JWTs and checks ownership and roles at its query and mutation boundaries. The frontend never assigns roles. Occupancy is checked inside the approval mutation, so overlapping approvals cannot both succeed.
- The public response exposes name and category. The authenticated board returns listing details and a trusted-lender badge, without exposing user IDs. Loan queries return only the current user's in/out records, unless the verified identity is an administrator.
- A loan transition and notification outbox entry are one mutation. Request automation exchanges an event ID, opaque recipient ID and status. The overdue response exchanges a loan ID, opaque recipient ID and day. Acknowledgement routes receive just the record key and day where applicable.
- Both directions sign the exact JSON payload and timestamp with separate HMAC keys. Receivers verify the signature and operation within a five-minute window. Replay-safe writes use the event ID or a loan and UTC day. Workflow exports contain no assigned keys or credentials.

## Production changes

Use managed Convex, separate Clerk and n8n production environments, HTTPS, scheduled secret rotation and execution-log retention limits. Replace the admin allowlist with a managed role and role-change audit trail. Deduplicate actual notification delivery with a provider idempotency key and a delivery ledger. Send failures to a monitored dead-letter queue, and replay through the same idempotent path. Paginate the overdue query and tool list, and confirm the business timezone and reminder opt-outs before launch.

## Verification

```sh
npm run typecheck
npm run build
npm test
```

The tests exercise listing ownership, administrator boundaries, overlapping booking decisions, return, signed ingress, rejection of malformed or replay-window-invalid requests, payload minimization, and duplicate acknowledgements. They also execute the JavaScript exported inside both n8n workflows and send the resulting envelopes through Convex HTTP actions.

The production Next.js build was verified in Chrome with three disposable Clerk development accounts and isolated browser sessions. The lender listed a tool, the borrower requested dates, and the lender approved and marked it returned. The borrower saw both updates live. The admin reviewed the loan activity, marked the lender trusted, and removed the listing. The signed-out catalog showed only the name and category. Both n8n workflow exports ran against local Convex, with a notification receipt and an overdue reminder recorded.

In a separate recovery check, a browser admin requeued a synthetic failed notification. The local n8n workflow recorded delivery against that same Convex event ID, advancing the lifetime attempt count from five to six.
