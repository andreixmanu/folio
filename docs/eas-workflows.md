# EAS Workflows

`.eas/workflows/android-preview.yml` runs on every push to `master`.

1. Fingerprint the Android project with the `preview` environment (same environment as the `preview` profile in `eas.json`).
2. Look for an existing Android build with that fingerprint on the `preview` profile.
3. If one exists, publish an EAS Update to the `preview` channel (`environment: preview`).
4. If none exists, start an Android `preview` build (internal APK).

`runtimeVersion.policy` stays `appVersion`. The fingerprint job does not need the `fingerprint` runtime policy. An update is delivered to preview builds whose runtime version is the app version in `app.json`. A native change that alters the fingerprint finds no build and produces a new Android preview build instead.

## Link GitHub on expo.dev

Push triggers run only after the Expo project is linked to GitHub. The project is already created (`owner` `andreixmanu`, slug `folio`).

1. Open the project on expo.dev: [andreixmanu/folio](https://expo.dev/accounts/andreixmanu/projects/folio).
2. Go to the project's GitHub settings ([how Expo describes this](https://docs.expo.dev/eas/workflows/get-started/#automate-workflows-with-github-events)).
3. Install the Expo GitHub app and grant it access to [andreixmanu/folio](https://github.com/andreixmanu/folio).
4. Connect that repository to this project.

The workflow file has to be on `master` for a push to that branch to start it. Runs show on the project's workflows page. A commit message containing `[eas skip]`, `[skip eas]`, or `[no eas]` skips the run.

Android preview credentials must already be set up for the build job (`eas credentials:configure-build -p android -e preview` if they are not). This repo does not start a build or a push.
