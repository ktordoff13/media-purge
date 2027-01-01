# Media Purge — working notes for Claude

Rule-based media cleanup for Plex & Jellyfin. NestJS 11 API + Angular 22 web in
one npm-workspaces repo, SQLite via TypeORM, shipped as a single Docker image.

**This app deletes people's files and has live users.** Two consequences shape
everything below: changes must be non-breaking for existing installs, and every
destructive path must honor the global dry-run switch.

## Commands

Run everything from the repo root.

```bash
npm run dev        # API :3000 (Swagger /api/docs), web :4200
npm test           # jest: rules, path mapping, *arr, providers, cleanup/downgrade safety
npm run test:web   # vitest: Angular core services, interceptor, pipes
npm run lint       # check-only eslint over apps/api (npm run lint:fix to auto-fix)
npm run build      # api (tsc) + web (ng build) — required before test:e2e
npm run test:e2e   # boots the BUILT api against mock Jellyfin/Radarr, walks the downgrade loop
```

**Node version trap:** the system `node` may be newer than the one
`better-sqlite3` was compiled against, and jest then dies with
`NODE_MODULE_VERSION` errors. The repo pins Node 24 (`.nvmrc`); prefix commands
with the Homebrew keg when that happens:

```bash
PATH="/opt/homebrew/opt/node@24/bin:$PATH" npm test
```

`npm run test:e2e` runs against `apps/api/dist`, so **rebuild first** — a stale
build produces confusing failures that look like real regressions.

## Release process

Follow this exactly; CI depends on the pieces lining up. Cut a release only
when the user asks for one.

1. **Pick the version.** Pre-1.0 semver: new features bump the **minor**, fixes
   only bump the **patch**. Breaking changes are avoided outright (see
   compatibility rules below) rather than versioned around.
2. **Bump `version` in the root `package.json`.** The per-workspace versions in
   `apps/*/package.json` are not maintained — leave them alone.
3. **Add a `CHANGELOG.md` section** directly under `## [Unreleased]`, formatted
   `## [X.Y.Z] - YYYY-MM-DD` with Keep a Changelog headings (`### Added`,
   `### Fixed`, `### Changed`). Write it for a user deciding whether to
   upgrade: what changed, why it matters, and anything to know about existing
   installs. `release.yml` extracts this exact section as the GitHub Release
   body and **fails the build if no section matches the tag**.
4. **Verify locally before tagging:** `npm run lint && npm test && npm run test:web && npm run build
   && npm run test:e2e`. All five must pass.
5. **Commit, tag, push:**
   ```bash
   git commit -m "vX.Y.Z: <summary>"
   git tag vX.Y.Z
   git push origin main vX.Y.Z
   ```
6. **Watch CI** (`gh run list --limit 4`, then `gh run watch <id> --exit-status`
   per run). Three workflows fire on a tag push:
   - `ci.yml` — lint, tests, build, e2e smoke (also runs on every PR)
   - `docker.yml` — publishes `ghcr.io/ktordoff13/media-purge:X.Y.Z` and `:X.Y`;
     `main` pushes also refresh `:latest`
   - `release.yml` — creates the GitHub Release from the changelog section
7. **Report the released version and image tags.** The user updates their unraid
   container by hand (no SSH into the server), then usually asks for
   verification against `http://192.168.50.11:8484`.

Docs that describe changed behavior (`README.md`, `docs/*.md`) belong in the
same commit as the change, not a follow-up.

## Compatibility rules for existing installs

- **Schema changes must be additive.** TypeORM runs with `synchronize: true`
  (`app.module.ts`), so new tables, new columns, and new values for `varchar`
  status fields apply automatically on upgrade. Never rename or drop a column;
  never repurpose an existing status value.
- **New settings need a default in `SETTINGS_DEFAULTS`.** `SettingsService.get`
  merges stored rows over the defaults, so older configs pick new fields up for
  free. Add the field to the DTO too — `ValidationPipe` runs with
  `whitelist: true` and silently strips anything undeclared.
- **New features ship disabled by default** and stay invisible until
  configured, so an upgrade changes nothing until the user opts in.
- **Backfill rather than migrate.** When new durable data can be derived from
  existing rows, do it idempotently in `onModuleInit` (see
  `CleanupService.onModuleInit`).
- Every destructive path checks `general.dryRun` and logs the would-be action
  instead of performing it.

## Testing expectations

Three layers, all guarded by CI:

- **Unit** — pure logic and HTTP contracts with `getJson`/`sendJson` mocked
  (`arr.service.spec.ts`, `rules.spec.ts`).
- **Integration** — real in-memory SQLite plus real services, faking only the
  edges (`downgrade.lifecycle.spec.ts`). Provider specs run the real provider
  against a mock HTTP server (`jellyfin.provider.spec.ts`).
- **E2E** — `scripts/e2e-smoke.mjs` boots the built API against in-process mock
  Jellyfin and Radarr servers and walks a full user journey.

When an integration's real-world behavior surprises us, encode it in the mocks
so the tests fail the way production would (see the notes below).

## Hard-won integration facts

These cost live debugging; do not re-derive them.

- **Radarr/Sonarr never replace a file they already have.** Even a quality the
  profile disallows still "meets cutoff", so switching the profile and
  searching grabs nothing. A downgrade must park the files in the recycle bin
  first, then `RescanMovie`/`RescanSeries` (poll the command to completion — the
  *arr decides from its database, not the disk), then search.
- **Plex deletes a movie record whose files all vanished** and creates a new
  `ratingKey` when a replacement imports. `providerItemId` is therefore not
  stable across a downgrade; match and suppress by external ids
  (TMDB/TVDB/IMDB), which survive.
- **Plex exposes `viewCount` for the token owner only.** All other users exist
  solely in `/status/sessions/history/all`, which carries an `accountID` per
  row and is returned oldest-first. History can be trimmed or cleared, so
  cross-user counts are a floor, not a guarantee.
- **Jellyfin can report `Played: true` with `PlayCount: 0`** (hand-marked
  watched, Trakt-style sync, state migrated from Emby). Never treat
  `PlayCount === 0` alone as "never watched".
- **Jellyfin library access is per user.** Never assume one user's listing is
  the whole library — union across every enabled user.
- **Large file moves take minutes** and outlast HTTP client timeouts. Long
  operations belong in the persistent job queue (`PurgeJobsService`) and behind
  the in-flight guard in `CleanupService`, so a timed-out client retrying
  cannot start a second move.

## Conventions

- Deletion decisions are always plain, readable heuristics — never AI. The
  optional local AI advisor produces display-only notes and must never
  influence scoring or deletions.
- Plex and Jellyfin are both first-class; nothing outside `providers/` may know
  which server it is talking to. Rules that need an unavailable capability
  disable themselves via `ProviderCapabilities`.
- Tautulli is never a dependency.
- Every action that touches files or the *arrs writes to the activity log with
  enough context to answer "what happened and why".
