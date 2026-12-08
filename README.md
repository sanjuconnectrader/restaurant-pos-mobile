# ServeFlow POS

ServeFlow POS is an Expo SDK 57 / React Native application for Android and iOS. Production APKs are built and distributed through GitHub Actions and GitHub Releases. The mobile app's POS API is maintained separately and defaults to `https://test-app-4b3b.onvoroa.com/api`.

## Run locally

1. Install dependencies with `npm ci`.
2. Run `npx expo start --dev-client`. Expo Go does not include this app's printer native modules.
3. To use another API, set `EXPO_PUBLIC_API_URL` in `.env.local` to the API root ending in `/api`.

## Android release and update flow

The installed Android app checks the public GitHub Releases API at launch, when returning to the foreground, every 30 minutes while active, and on **More → Check for updates**. It applies a 30-minute check cooldown and saves an optional update reminder for 24 hours after dismissal. It downloads only an APK named `ServeFlow-POS-v<tag>.apk` from this repository's HTTPS GitHub release. Android's package installer performs the actual package identity and signing-certificate compatibility checks and asks the user to approve installation. The app cannot silently install APKs.

The updater shows the release notes and date. Releases can carry an HTML comment policy marker:

`<!-- serveflow-update: {"mandatory":false,"minimumVersion":null} -->`

The GitHub workflow appends this marker from `.github/release-policy.json`. Leave `mandatory` false for normal releases. Set it true only after the corresponding APK is built and attached. An optional `minimumVersion` makes the update mandatory only for clients below that version. Mandatory updates block dismissal in the app UI; Android still controls download/install confirmation. This policy affects the latest release only.

## Publish an Android APK

1. Increment `expo.version` in `app.json` and set `package.json` to the same value. Increment `android.versionCode` using `major * 1,000,000 + minor * 1,000 + patch` (for example, `1.0.10` → `1000010`). The workflow rejects mismatched versions, an incorrect version code, duplicate tags, and version downgrades.
2. Update `.github/release-policy.json` for that release. Keep mandatory enforcement disabled unless the release is available and ready.
3. Push the code to `production`, then manually start **Build production APK** in GitHub Actions when you're ready to publish. It installs from the lockfile, runs Expo lint and TypeScript checks, generates Android with Expo prebuild, builds the APK, computes a SHA-256 sidecar, and publishes both assets under `v<version>`. Manual publication avoids creating a public release from a routine code push.
4. Clients check GitHub for that release and install through the Android package installer. Installing over the existing package preserves app data when Android accepts the same application ID and signing certificate.

`EXPO_PUBLIC_API_URL` is optional in GitHub Actions; the default is the Onvoroa `/api` URL. Set a repository Actions variable with that name to override it. The API being unavailable does not prevent APK update checks, which use GitHub directly.

## Important release limitation

This repository currently has no configured production Android keystore or signing secrets. The workflow now downloads the latest published APK and compares its signing certificate with the candidate APK; it refuses to publish if they differ, because Android would reject an in-place update. This check protects users but can block a release until a stable original signing key is configured. Do not rotate or replace the signing key without verifying the published APK certificate and testing an upgrade. The checksum file is published for independent verification; the app currently relies on HTTPS transport and Android's installer validation and does not itself compare the checksum before opening the installer.

This updater applies to Android APK releases only. iOS distribution and server-side release analytics/admin management are not configured. Expo Updates is disabled; updates that change native code or dependencies always require a new APK build. No EAS build or update service is used.

## Project structure

- `src/app/`: Expo Router screens and navigation.
- `src/api/`: POS backend calls and response handling.
- `src/services/app-update-manager.ts`: GitHub release detection, version policy, download, and Android installer handoff.
- `src/components/AppUpdateModal.tsx`: optional/mandatory update experience.
- `.github/workflows/build-production-apk.yml`: GitHub Actions release pipeline.
- `.github/release-policy.json`: mandatory update policy for the next generated release.

## Checks

Run `npx expo lint` and `npx tsc --noEmit`. Do not submit real OTPs or register accounts as part of update validation.
