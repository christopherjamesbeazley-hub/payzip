# Payzip Memberships

The gateway exposes an app-scoped JSON API at `/api/memberships`. FLIPSIDE is the first client. One-time exports continue through `/api/export-order`, independent of membership configuration.

## Setup

1. Install with `npm ci`, then run `npm test`. Use a Stripe sandbox and a separate Netlify development deployment for the first end-to-end payment. Keep production and test keys and storage separate.
2. Register each app in `lib/membership-plans.mjs`. Set `PAYZIP_MODE=test` and supply a Stripe provisioning credential in `PAYZIP_PROVISION_KEY` to the operator process only. Run `node scripts/configure-memberships.mjs flipside`. This creates or reuses lookup-key prices and a dedicated portal. Copy its three non-secret settings to Netlify Functions. For a live rollout use live mode, the matching account and the explicit `--confirm-live` flag. Never add provisioning credentials to the app or repository.
3. Create a dedicated Stripe webhook destination pointing at the gateway's HTTPS `/api/webhook/memberships` endpoint. Subscribe to the event list exported by `netlify/functions/membership-webhook.mjs`. Keep the existing payment webhook separate. Store the new signing secret as `PAYZIP_MEMBER_WEBHOOK_SECRET`.
4. In Netlify Functions configure `PAYZIP_MODE`, `PAYZIP_MEMBER_KEY` (restricted Stripe key for customer creation, Checkout Session creation/read/expiration, subscriptions and invoice reads, and portal session creation), and `PAYZIP_AUTH_SECRET` (stable random secret with at least 32 bytes of entropy). Use a verified Resend sender address in `PAYZIP_MAIL_FROM` and a sending-only `PAYZIP_RESEND_KEY`. These secrets belong in the host's protected environment. The auth secret identifies members. Rotating it requires migrating customer mappings to avoid duplicate accounts.
5. Redeploy. Check the plans response for the expected mode. The configuration check detects missing settings, not credential validity. Test sign-in, checkout, first payment, repeat access, payment failure, plan changes and end-of-term cancellation before distributing the app. Live mode only runs in Netlify production.

## Client contract

Send POST requests with a JSON body as text/plain and no cookies. Specify `app` and `action` every time. Use HTTPS. Never log codes or bearer tokens.

- `plans` returns the public monthly plan catalogue, availability and mode. Never take amounts or price IDs from the browser.
- `send` with `email` requests a six-digit code. `verify` with the same email and `code` returns a random app-specific bearer token. A code is single-use, lasts ten minutes and permits five attempts. A session lasts 30 days. `logout` revokes the current token.
- Include `token` on all subsequent requests. `checkout` takes a `plan` key, e.g. creator. Open the returned Stripe URL. Repeating a request resumes the pending checkout. If another plan is pending, offer `discard_checkout` to expire that unpaid session first. Never treat a redirect as payment confirmation.
- `status` checks Stripe for current access. `portal` returns a short-lived link for plan changes, invoices, payment methods and cancellation. The portal uses immediate invoicing for prorated changes and cancellation at period end.
- `authorize` takes a feature key such as `exports`. Call from the app server immediately before protected work. Require HTTP 200, allowed true and a matching subject where relevant. Enforce numeric quotas in the consuming app. A null brand quota means unlimited. Use the membership subject as an app-scoped identifier, never as a token.
- Webhooks verify the raw payload signature, deduplicate event IDs and reconcile against current Stripe subscriptions. Access checks also read Stripe directly. Missing payment, past-due, paused, cancelled or expired subscriptions do not unlock features. A scheduled cancellation remains active until the paid term ends.

Netlify Blobs stores per-app customer mappings, expiring email sessions, code digests, rate counters, checkout references and webhook state. No images are required. Expired records are rejected at read time. Set a retention and cleanup policy before wide rollout. The standalone FLIPSIDE client is a private pilot. A local HTML editor can be modified. Put valuable protected work behind an authenticated server before treating this as copy protection.

## Existing Payzip production gateway

With PAYZIP_USE_GATEWAY=true in production, the existing signature-verified /api/webhook/stripe handler also reconciles membership events. Keep its original checkout events and add the subscription and invoice events listed above. The dedicated destination is an alternative. The existing Stripe key is used only if a separate membership key is absent. A cached subscription and invoice read check blocks checkout if access is missing. Supply a separate restricted PAYZIP_MEMBER_KEY if required.

The Personal plan accepts default scopes for non-secret IDs. Store private credentials as Netlify secrets. PAYZIP_MODE must remain unset until email delivery is ready. Test in isolation before enabling live billing.
