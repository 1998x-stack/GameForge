# Downloadable Game Builds

## User flow

1. Create a 2D game with the Agent, or edit a level in **Three.js 3D**.
2. Run **Build** / **Build & Preview**. A successful build produces an immutable
   build ID and two downloadable files.
3. In **Game Preview**, select **HTML** or **ZIP**. The Three.js editor's **HTML**
   button also builds and downloads the current level, with conflict protection.
4. Optionally publish the same output through the existing GitHub Pages workflow.

## Artifacts and endpoints

- Previews use a specific build ID or resolve the committed version in `output/latest.json`. Unversioned projects can still open `output/index.html`.
- Each `output/builds/{buildId}/` contains `index.html`, `game.zip`, `game.zip.sha256`, and `manifest.json`. Current 3D builds also store `scene3d.json`.
- `GET /api/scene3d/:sessionId?versions=1` lists the latest 20 editable 3D snapshots. Append `?build=<uuid>` instead to load one as a draft.
- GET /api/builds/:sessionId returns the latest manifest or null.
- GET /api/builds/:sessionId/:buildId/download?format=html|zip returns an
  authenticated attachment with no-store, nosniff, and CSP sandbox.

Only valid UUID session/build IDs are accepted. The API requires the existing
signed, session-scoped capability cookie. Build outputs are stored atomically,
checked for symlinks, and HTML is checked against the manifest SHA-256 before
download. A failed build cannot create a new successful download pointer.

`game.zip` contains the identical HTML, manifest and a short README. Current
Three.js ZIP files include `scene3d.json` and `LICENSE-THREE.txt`. After extracting
the ZIP, import the scene file to edit the level in a different project.

## Interrupted publication

The local SQLite writer serializes publication and recovery. An atomic rename
exposes `output/.publishing` with the digests, staged replacements and backups.
Moving `latest.json` commits the version. On the next access, recovery checks
the digests and restores an interrupted publication or completes the committed
one. An independent change to the scene draft is preserved. Unexpected files
or corrupt backups stop automatic recovery. Keep the journal for diagnosis.
An interrupted archive may remain under `output/builds/.staging-*` and does
not appear in playable versions. Back up the workspaces and SQLite separately.

## Offline guarantees

Three.js exports embed the pinned **Three.js r180** renderer and core as data
URLs. An import map shares a single copy of core between the import and
re-export. The runtime checks the files and MIT license from `vendor/` before
embedding them. Use a browser supporting WebGL 2 and import maps. The exported
game runs locally without the studio or a CDN.

2D exports already inline known scripts/ and assets/, but Agent-authored
code may still issue arbitrary network requests. Hence 2D manifests deliberately
do **not** assert offline compatibility. The studio does not currently support
offline packaging of dynamically fetched external assets or arbitrary JS imports.

## Verification

- npm run typecheck
- npm test
- npm run build
- npm run test:browser after npx playwright install chromium
- npm run test:3d
- npm run test:scene-recovery after a production build

Regression cases cover version isolation, the ZIP central directory, integrity
checks, session authorization, path/symlink rejection, offline Three.js
module embedding, and browser UI download links.

## Limitations

- This feature produces browser games, not platform-native EXE / APP files.
- ZIP output uses DEFLATE via the Node standard library; no bundler or npm
  dependency is added.
- Old builds are retained in the workspace. Automatic TTL/quota cleanup is a
  separate operational concern; configure workspace retention in deployments.
- Current GitHub Pages publisher still reads output/index.html, so it
  publishes the current build, not an arbitrarily selected historical build.
