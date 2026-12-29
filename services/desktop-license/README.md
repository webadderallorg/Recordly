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

License requests must send `expectedAccount` and `signingKeyId`, the lowercase SHA-256 hex digest of the configured public key in SPKI DER format. Check both against the authenticated account and supported signing keys before selecting or moving any seat. This compatibility check does not replace authentication or signature verification.

### Signing key rotation

Deploy clients that accept multi-signature receipts before rotating. First stage both keys on **every** replica and worker with the old key primary and the new key included in the supported set. Verify dual signatures before shipping the new build. Then switch the primary. Open the reference registry with `openRegistry(file, currentPrivateKey, Date.now, [previousPrivateKey])` on every server and delivery worker. Only include trusted keys. The registry supports up to eight keys including the current one. It signs each receipt payload with every supported key, signs checkout proofs with the requesting build’s supported key, and uses the current key for new gifts. Existing gift links are regenerated using the key whose token matches the original stored hash.

Keep each prior key available through its supported rollback window and until its pending gift deliveries are drained. Verify both builds can refresh and read the shared receipt offline. Builds predating multi-signature support require a client update before the switch. A key that is no longer trusted must be removed. An unknown key cannot authorize a seat change or checkout, but sync still reports a missing assignment so the installation can learn about refunds. List and accept transfers only when the destination build predates the seat cutoff.

### Offline storage

Each installation keeps a device secret and three copies of the latest signed decision in the license profile (`locks`, `transactions`, and `receipts`). Preserve the whole directory. Each per-account SQLite file stores one numbered decision. Refresh locks at least two copies in a fixed order before changing a seat. Two successful commits tolerate a missing or stale copy. Offline verification requires two populated copies, uses the newest revision and verifies its signature, account, device and cutoff. A signed-out installation cannot obtain a new grant.

This first release does not import developer-only receipt files from earlier preview snapshots. Sync once online when upgrading a preview profile. If fewer than two stores are writable, Electron may check status but cannot durably publish the result. Restore profile access and refresh before relying on offline access.

During emergency retirement, remove the compromised key on every host, stop old workers, and reconcile outstanding sends. Capture `generation = registry.giftGeneration(payment)` in the durable reconciliation job before the first attempt. Reuse this value on every retry. A mismatched generation returns zero without changing any links. Use the private `registry.reissuePendingGifts(payment, { generation })` reconciler method for unacknowledged orders after any active reservation expires. This invalidates unclaimed links and allows retries with the new key, including after a dispute is resolved. Never expose this method to buyers. The sender must honor the supplied idempotency key, which binds the payment, verified recipient, links and update cutoff.

Support the authenticated read-only `status` action for profiles without a writable transaction store. Return only the current assignment or an account-bound inactive result. Never assign or move a seat in this action.

For a compromised signer, include previously acknowledged orders with unclaimed links in reconciliation. Use `reissuePendingGifts(payment, { generation, includeDelivered: true })` once per affected order to invalidate the outstanding links and queue replacements. Existing redeemed seats stay assigned. On a delivery retry to a different verified email address, the worker invalidates outstanding links before sending replacements. An earlier recipient may already have redeemed a link before the change. Such claims require separate support review.

Removing a compromised signer from the service cannot change the public key pinned in an offline installation. Ship and require a replacement build with a trusted verifier during incident response. A permanently disconnected old build cannot receive that change. A successful mail send is checked against the verified address again before acknowledgment. Claims already completed before an address change is detected require support review.

Production identity integration must serialize changes to the buyer's verified address with final delivery acknowledgment, for example by using a shared per-buyer lock during the final lookup and acknowledgment. The local simulator has a fixed address. Two asynchronous lookups alone cannot provide that guarantee across separate hosted identity and mail systems.

Unclaimed links become available after the delivery acknowledgment commits. A failed, interrupted or disputed send leaves them unavailable until successful delivery. Existing claimed seats retain their owners during replacement.
