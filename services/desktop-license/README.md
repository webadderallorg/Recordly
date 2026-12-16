# Desktop gifts

This is a local Node 24 reference implementation. Production checkout, authentication, email delivery and payment reconciliation belong to the private billing service. The self-hosted sharing worker does not serve billing routes.

- After verifying a paid checkout against the expected Stripe price, purchase account and environment, call `registry.issue` with the stable payment ID, account, device count, USD subtotal in cents before tax, currency and payment timestamp in UTC seconds. Replays must reuse the same payment ID. Each order assigns one seat to the purchaser and leaves the remainder for gifts.
- Drain `deliverPurchase` with a verified buyer-email lookup and a transactional sender that honors the supplied idempotency key. Run the job periodically and continue with other buyers after a failed attempt. Each attempt reserves its order for 60 seconds. Disable email tracking and link rewriting. Keep the original signing key available until delivery succeeds. Avoid logging message bodies or gift URLs.
- Mount `handleDesktopRequest` with a verifier that authenticates the bearer token and returns its confirmed user. The web library preserves the fragment in session storage through sign-in. Only an explicit authenticated redeem request assigns ownership. An owner can move the activation between devices. The original purchaser cannot reassign a redeemed gift.
- The first installation to sync an unassigned seat activates it. The update window begins at payment. Refunds and disputes affect every seat on that payment at the next successful sync. Offline receipts remain usable for covered versions. Send verified state changes through `setState`.
- The production service must supply signed release metadata and the public key to packaged builds. Keep checkout disabled until fulfillment, delivery, recovery and the terms for commercial use are verified.

Run `node --test services/desktop-license/registry.test.mjs` for local fixtures. For development only, run `node services/desktop-license/dev.mjs serve` and `node services/desktop-license/dev.mjs issue ACCOUNT_ID 3`. Test messages are written under the private development directory. Simulated links work only with the matching local registry. Use the simulator's `redeem ACCOUNT_ID TEST_LINK` command for local fixtures. Never pass real gifts to the CLI.

## Official checkout

Official builds accept a PEM Ed25519 public key in `RECORDLY_DESKTOP_PUBLIC_KEY` and the release’s feature timestamp in UTC seconds in `RECORDLY_DESKTOP_FEATURE_AT`. Set both as repository variables for the official build and release workflows or supply them as environment variables locally. Keep the feature timestamp unchanged for maintenance rebuilds. The private signing key stays on the hosted service. Without the public metadata the app remains in preview mode.

The authenticated status must advertise `desktopOffer: "usd69-v1"`. A verified receipt or a signature over `recordly.desktop.checkout.v1:<account>:<device>` confirms compatibility with the configured service. Desktop checkout posts only the device count and quoted total in USD cents to `/api/billing/desktop/checkout`. The service recomputes the total. Only a signed receipt enables desktop access.

Before enabling sales, deploy the matching license endpoint. Derive the account from the verified bearer token and reject a mismatched `expectedAccount` before changing assignments. Include the authenticated `account` on inactive, elsewhere and stale replies. The read-only `checkout` license action returns that account and the device-bound proof without assigning a seat. An active reply may also list transfer choices when the current seat does not cover the build.

Electron checks the production billing offer and signing compatibility before opening checkout. The hosted checkout handler must independently enforce sale availability, buyer eligibility and the quoted total for every request. A signing proof alone cannot authorize a sale.

License requests must send `expectedAccount` and `signingKeyId`, the lowercase SHA-256 hex digest of the configured public key in SPKI DER format. Check both against the authenticated account and current signing key before selecting or moving any seat. This compatibility check does not replace authentication or signature verification.

After key rotation, keep authenticated sync available for older builds. If the installation no longer has a paid assignment, return the account-bound inactive decision even on a signer mismatch. A mismatched key must never authorize a seat change or checkout. List and accept transfers only when the destination build predates the seat cutoff.
