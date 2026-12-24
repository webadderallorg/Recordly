# Releasing Recordly

This repository now uses `electron-builder` + `electron-updater` for macOS, Windows, and Linux auto-updates.

For this Electron app, that is the right path instead of wiring Sparkle.framework directly. On macOS, `electron-updater` handles the release metadata and update flow that Sparkle would otherwise cover in a native app, while still sharing the same GitHub Releases pipeline used by Windows and Linux.

## What the release workflow does

When you publish a GitHub release tagged like `v1.2.3`, `.github/workflows/release.yml` will:

- validate that `package.json` is also `1.2.3`
- build signed macOS x64 and arm64 artifacts
- notarize the macOS builds
- merge the dual-architecture `latest-mac.yml` metadata into one release asset
- build and sign the Windows NSIS installer
- build the Linux AppImage
- publish installer artifacts and auto-update metadata files to the GitHub release
- dispatch the Homebrew and WinGet workflows after the latest stable release assets are available

Stable release packages check GitHub Releases for:

- `latest-mac.yml`
- `latest.yml`
- `latest-linux.yml`

## Official binary profile

For a stable release using the [official desktop licence](build/recordly-official-license.txt)
from the tagged source, add this line to the GitHub release description before publishing:

```html
<!-- release-profile: official -->
```

Use a new tag for the first official build. Rebuilding an existing tag uses the same
marker. The workflow records the official profile as a release asset to prevent
switching licence profiles on a tag during a rebuild.
The official profile bundles the terms alongside the existing third-party notices and
source materials. The Windows NSIS installer also displays the terms.

Official installations use the same stable update feed as earlier AGPL installations.
Publish official 2.0 as GitHub's **Latest** release so older stable clients can discover
the in-place update. To stage the release, run **Publish Release** manually against
the official draft, verify its installers and update metadata, then publish it as
Latest. The publish event checks the staged assets against their uploaded checksums
and preserves them. To rebuild, run **Publish Release** manually again. Explain the
licence change in the GitHub release notes.

Official builds follow stable releases even if the previous install opted into betas.
Keep future production stable releases on the official build profile. The release
workflow skips the existing Homebrew and WinGet update dispatch and Linux AppImage
zsync feed for official builds. Local builds use AGPL and have no automatic update feed
by default.

For a local packaging test, set `RECORDLY_RELEASE_PROFILE=official` and
pass `--config electron-builder.release.cjs --publish never`
to Electron Builder. To get official-profile test installers from GitHub Actions,
run **Build Electron App** on the branch you want to test and select `official`
under **Desktop licence to package in the test build**. This workflow uploads
Actions artifacts without publishing a release. The Store workflow has its own
packaging configuration.

## Required GitHub secrets

### Unsplash wallpaper search

Release builds search Unsplash through the wallpaper search worker in
`services/wallpaper-search`, so the Unsplash Access Key never ships in the app. Deploy it once
(see that folder's README), then set the `RECORDLY_WALLPAPER_SEARCH_URL` repository **variable**
to its address, for example `https://wallpapers.recordly.dev`. `npm run release:check-cloud`
fails the release without it. Unsplash demo applications are limited to 50 requests per hour
for every user combined, so apply for production access before shipping.

### macOS signing and notarization

Set these repository secrets:

- `APPLE_SIGNING_CERTIFICATE_P12_BASE64`
- `APPLE_SIGNING_CERTIFICATE_PASSWORD`
- `APPLE_ID`
- `APPLE_APP_SPECIFIC_PASSWORD`
- `APPLE_TEAM_ID`

`APPLE_SIGNING_CERTIFICATE_P12_BASE64` must be a base64-encoded `.p12` export of a `Developer ID Application` certificate.

If the certificate you currently have is only `Apple Development`, that is not enough for public notarized releases and auto-update distribution. You need `Developer ID Application`.

To export and encode the certificate:

```bash
security export -k ~/Library/Keychains/login.keychain-db -t identities -f pkcs12 -P "YOUR_P12_PASSWORD" -o recordly-mac-signing.p12
base64 < recordly-mac-signing.p12 | pbcopy
```

Paste the copied base64 into `APPLE_SIGNING_CERTIFICATE_P12_BASE64` and the export password into `APPLE_SIGNING_CERTIFICATE_PASSWORD`.

### Windows signing

Set these repository secrets:

- `WINDOWS_SIGNING_CERTIFICATE_P12_BASE64`
- `WINDOWS_SIGNING_CERTIFICATE_PASSWORD`

These should point to an Authenticode code-signing certificate exported as `.p12` and then base64-encoded.

### Homebrew and WinGet automation

After uploading the assets for the latest published stable release, the release
workflow dispatches both publishers with that release's tag. To retry a channel,
dispatch its workflow with the same tag. Drafts, prereleases, and older stable
releases do not update either package manager.

Set these repository secrets for automatic package-manager PRs:

- `HOMEBREW_TAP_TOKEN` with Contents and Pull requests write access to the tap
  repository. The Homebrew workflow downloads Recordly assets using its own
  repository token.
- `WINGET_ACC_TOKEN` with the WinGet Releaser's required `public_repo` scope and
  write access to the `winget-pkgs` fork. The `Webadderall.Recordly` package already
  exists in the community repository.

Optional repository variables:

- `HOMEBREW_TAP_REPO` (defaults to `webadderall/homebrew-tap`)
- `HOMEBREW_TAP_AUTO_MERGE`
- `WINGET_FORK_OWNER` (defaults to `webadderall`, the owner of the existing fork)

## Release flow

1. Bump `package.json` to the version you want to ship.
2. Commit and push that version.
3. Create a Git tag in the form `vX.Y.Z`.
4. Create and publish a GitHub release for that tag. Prefer the helper so custom notes are prepended while GitHub still generates the contributor section:

```bash
npm run release:create -- --tag v1.2.3 --title "v1.2.3" --notes-file ./release-notes.md
```

For prereleases:

```bash
npm run release:create -- --tag v1.2.0-beta.2 --title "v1.2.0 beta-2" --prerelease --notes-file ./release-notes.md
```

This uses `gh release create --generate-notes`, which keeps GitHub's generated change summary and contributor list instead of replacing it with a fully manual release body.

5. The `Publish Release` workflow builds, signs, notarizes, uploads, and publishes update metadata.

That is the normal path if you want “click new release and let CI do the rest.”

## Rebuilding an existing release

If you need to rerun publishing for an existing tag, use the manual dispatch for `.github/workflows/release.yml` and provide the existing tag.

## Notes

- macOS auto-updates require the `zip` target in addition to `dmg`, because `latest-mac.yml` is generated from the zipped build.
- macOS arm64 and x64 builds both publish updater zips, and the release workflow merges them into one `latest-mac.yml` so `electron-updater` can choose the correct architecture automatically.
- The release workflow publishes versioned artifact names so the generated update metadata matches the uploaded files.
- `build.yml` is intentionally forced to `--publish never` so ad hoc CI builds do not accidentally upload to a draft release.
