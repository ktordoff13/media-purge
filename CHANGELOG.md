# Changelog

All notable changes to Media Purge are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: minor = new features,
patch = fixes only).

Docker images for each release are published to GHCR as `:X.Y.Z` and `:X.Y`
tags; `:latest` tracks the `main` branch.

## [Unreleased]

## [0.7.2] - 2027-01-02

### Fixed

- **Empty `0 B` ghost shows are no longer recommended.** When episodes are
  removed from disk but an empty folder (or `.nfo` / poster) remains, Jellyfin
  still lists the `Series` with `0 B` and no files while Plex drops it. Scans
  now exclude virtual/missing Jellyfin episode placeholders and filter out
  empty `0 B` / 0-file ghost items after cross-source merging so they never
  clutter Recommendations or Library Footprint.
- **More reliable Plex + Jellyfin cross-source merging.** Cross-source matching
  now parses legacy Plex agent GUIDs and `?lang=...` query suffixes, matches
  identical files across different container mount prefixes by relative media
  path suffix, and falls back to normalized title + exact year (when external
  IDs do not conflict) so watch history combines reliably across both servers.

## [0.7.1] - 2027-01-01

### Fixed

- **Instant deletes now always remove the item from Recommendations.** With
  single-mount instant moves, a single-item delete can finish before the
  enqueue request even returns. Back-to-back single-item deletes both ended at
  `done: 1`, so the UI missed the completion and left removed items on screen
  until a manual refresh. The queue now exposes a monotonic `completedSeq`
  counter so the Recommendations list reloads and shows a toast (or the real
  error message on failure) every time.
- **Binned and recently purged items are no longer re-recommended on scan.**
  Running a scan before Plex empties trash or Jellyfin refreshes its library
  previously turned stale server records for already-deleted items back into
  open recommendations. Scans now suppress anything currently in the recycle
  bin (restoring makes it eligible again) as well as stale ghost records for
  purged deletions, while still allowing genuinely re-downloaded copies with a
  newer import date.

## [0.7.0] - 2027-01-01

### Added

- **Plex / Jellyfin source badges & Server filter.** When multiple media
  servers are configured, Dashboard library cards and Recommendation cards now
  display color-coded server pills (gold for Plex, violet for Jellyfin, or both
  when items were combined across servers), and Recommendations adds a
  **Server** filter dropdown.
- **Auto-ignore markers in the recycle bin.** Moving files to the recycle bin
  now automatically creates `.plexignore` and `.ignore` in the recycle bin root
  so Plex and Jellyfin never index binned files inside `/media/.media-purge-bin`.

### Changed

- **Instant single-mount recycle bin default (`/media/.media-purge-bin`).**
  Removed the separate `/recycle-bin` bind mount from the unraid template,
  `docker-compose.yml`, and docs, and changed the default recycle bin directory
  to `/media/.media-purge-bin`. Using two separate Docker bind mounts forces
  Linux to reject `rename()` with `EXDEV` and copy every gigabyte; keeping the
  recycle bin inside `/media` lets unraid's `shfs` perform instant atomic
  renames.

### Notes for existing installs

- Existing installs keep their saved `/recycle-bin` setting until you change
  it. Once any existing Recycle Bin entries are restored or purged, switch
  **Settings → General → Recycle bin directory** to `/media/.media-purge-bin`
  for instant moves and remove the old `/recycle-bin` bind mount.

## [0.6.0] - 2027-01-01

### Changed

- **Full UI redesign (light & dark modes).** Refreshed the entire web app with
  a unified storage-console design system: Plus Jakarta Sans + Inter +
  JetBrains Mono typography, crisp bordered cards across dark obsidian-slate
  and clean light surfaces, an always-visible Dry-run / Live Mode status pill
  in the sidebar, a unified Recommendations filter toolbar and sticky bulk
  action bar, poster fallback frames, compact rule-reason badges with point
  pills, and refreshed Dashboard, Rules, Recycle Bin, Activity, Maintenance,
  and Settings views.

### Fixed

- **Clearer canceled-purge status & real per-file progress.** Clicking `×` to
  cancel a purge queue now switches the sidenav widget to an amber **"Stopping
  queue"** state with a `Canceled` badge, hides the `×` button, and clearly
  explains that the in-flight item is finishing so files aren't left half-moved
  (along with how many queued items were dropped). The progress bar now also
  reflects per-file progress within the active item (and animates
  indeterminately for single-file moves) instead of sitting at 0%.

### Notes for existing installs

- Additive API response fields (`canceling` and `canceled` on
  `GET/POST/DELETE /api/v1/recommendations/queue`); no database schema changes.

## [0.5.0] - 2027-01-01

### Added

- **Cross-source watch-state aggregation & deduplication (Plex + Jellyfin).**
  When multiple media sources are enabled against the same media share (e.g.,
  both Plex and Jellyfin), scans now automatically match and merge identical
  items across servers (matching first by overlapping translated file paths so
  separate 4K/1080p libraries stay distinct, then by external IDs — TMDB, TVDB,
  IMDB):
  - **Play counts** are summed across servers and **last played** takes the
    most recent play on either server — watching something on Jellyfin prevents
    Plex from flagging it as never watched.
  - **Watched episodes** take the highest count, **series status**
    (`ended`/`continuing`) is filled in from whichever server reports it,
    **`addedAt`** keeps the earliest date so adding a second server later
    preserves true library age, and **labels/tags** are unioned so a `keep`
    label on either server protects the item.
  - **Library totals and recommendations** are deduplicated so shared files are
    counted and suggested once instead of once per server.
  - **Protected items, settled decisions, and pending downgrades** carry across
    merged source identities.
- **Per-server play breakdown in Recommendations.** Expanding a recommendation
  that was combined from multiple servers now shows the per-source play count
  breakdown (e.g., `Combined: Plex (0) + Jellyfin (2)`).

### Notes for existing installs

- Single-source installs see zero behavior change — merging is a pass-through
  when only one source is enabled.
- Fully additive (uses the existing `providerData` column; no schema changes).

## [0.4.0] - 2027-01-01

### Added

- **Excluded libraries picker in Settings.** Saved media sources now let you
  load their libraries and choose which ones to skip during scans directly in
  Settings → Media sources.
- **API-key unlock flow in the web UI.** When `Settings → Security → API key`
  is enabled, the web UI now sends `X-Api-Key` automatically (including for
  Activity CSV exports), prompts for the key on `401` instead of locking you
  out, and stays in sync when you set or clear the key.
- **Recommendations usability upgrades.** Added instant title search, "Select
  all visible", bulk **Protect** and bulk **Downgrade** actions, a **Retry
  downgrade** button on stalled `Downgrading` items, and library deep-links
  from Dashboard library cards (`?library=...`).
- **Radarr IMDB fallback.** Movie lookups in Radarr now fall back to `imdbId`
  when a movie lacks a TMDB id (or isn't matched by TMDB).
- **Frontend unit test suite in CI.** Added Vitest coverage for `apps/web` and
  wired it into `ci.yml`, alongside new API safety specs for `CleanupService`,
  `MaintenanceService`, `ApiKeyGuard`, and `ScanService`.

### Fixed

- **Dry-run mode now guards recycle-bin purges too.** Both manual "Purge now"
  and the hourly retention cron now respect `general.dryRun` instead of
  deleting binned files while dry-run is enabled. Restore and purge operations
  are also guarded against concurrent requests.
- **Atomic-style rollback on failed multi-file moves.** If moving a multi-file
  item (e.g., a TV show) to the recycle bin fails mid-batch, already-moved
  files are rolled back to their original paths instead of being stranded in
  the bin without a database entry.
- **Unprotecting an item after a restart works properly.** Startup backfill of
  `settled_item` now skips protected items, so removing protection later no
  longer leaves a permanent suppression behind.
- **Stale scan recovery & stable dashboard.** Scans interrupted by a container
  restart are marked `failed` on startup instead of staying `running` forever
  and looping dashboard polls. The dashboard and recommendations list now use
  the latest *completed* scan (and pending `downgrading` items remain visible
  across scans).
- **Path-mapping segment boundaries.** `translatePath` now respects `/`
  boundaries, preventing a mapping like `/media` → `/mnt/media` from corrupting
  sibling paths like `/media-4k/...`.
- **Jellyfin 12 API authentication.** API requests, maintenance tasks, and
  proxied poster images now authenticate with the `Authorization: MediaBrowser
  Token="..."` header instead of `X-Emby-Token` / `?api_key=`.
- **Recommendations library dropdown & queue summaries.** Filtering by one
  library no longer hides the other libraries in the dropdown, Recycle Bin
  badges downgrade backups with profile-revert confirmation, and purge queue
  toasts accurately distinguish downgrades from deletions.
- **Cron validation & instant reload.** Invalid scan cron expressions are
  rejected immediately on save, and valid schedule changes take effect right
  away without waiting up to 5 minutes.

### Changed

- **Secret masking & hardened auth.** `GET /sources`, `GET /settings/radarr`,
  `GET /settings/sonarr`, and `GET /settings/security` now mask stored secrets
  (`••••••••`) while preserving existing values on `PUT` unless changed;
  `RecommendationsPage` reads capability flags from `/stats/setup` without
  fetching *arr settings; `ApiKeyGuard` uses `crypto.timingSafeEqual`.
- **Clearer `duplicate-versions` rule wording.** Explicitly notes that
  approving moves all file copies to the recycle bin.
- **Strict CI linting.** `npm run lint` now checks without `--fix` so CI
  catches formatting/lint drift (`npm run lint:fix` applies auto-fixes).

### Notes for existing installs

- Fully non-breaking — no schema drops or manual migration required.
- If you previously enabled `Settings → Security → API key`, reload the UI and
  enter your key once in the unlock prompt to store it in the browser.

## [0.3.1] - 2026-09-08

### Fixed

- **Jellyfin: items marked as watched were treated as never watched.** Jellyfin
  can report `Played: true` with `PlayCount: 0` — when someone marks an item
  watched by hand, when a Trakt-style sync writes the state, or when a library
  was migrated from Emby. Only `PlayCount` was summed, so those items scored as
  never played and could be recommended for deletion despite a user having
  explicitly marked them seen. Each user now contributes at least one play when
  their state says played. Series were affected the same way (episodes marked
  played with a zero count left the show at `playCount: 0`), though the
  watched-episode count was always correct.
- **Jellyfin: series only a non-first user could see were never scanned.** The
  series listing stopped at the first user that returned anything, assuming one
  user always sees the whole library. With per-user library restrictions or
  parental controls, shows visible only to a later user were missing from the
  scan entirely — not just their watch stats. Series are now unioned across
  every enabled user, matching how movies were already handled.
- **Plex: play history is now fetched newest-first.** The log is returned
  oldest-first, so a server whose history exceeded the 100,000-entry cap would
  have kept its oldest plays and dropped the recent ones that decide whether
  something was watched lately. Hitting the cap now also logs a warning naming
  the cutoff date instead of truncating silently.

### Notes

- Plex's cross-user aggregation was audited against a live four-account server:
  all accounts' plays are captured, and of 368 items played only by non-owner
  accounts, none were flagged "never watched". No Plex behavior change beyond
  the history ordering above.
- New regression suite runs the real Jellyfin provider against a mock
  two-user server covering cross-user counts, the marked-watched quirk,
  disabled users, and restricted-library series.

## [0.3.0] - 2026-09-03

### Added

- **Scan history pruning.** Every scan stores a full library snapshot, so the
  database previously grew without bound. Scans beyond a configurable
  retention (Settings → General → "Scans to keep", default 20) are now pruned
  after each scan. A scan is kept while it still has live work attached
  (files in the recycle bin, a pending downgrade). Dismissals, downgrades,
  protections, and the activity log are never pruned.
- **Durable decisions.** Dismissed and downgraded verdicts now live in their
  own `settled_item` table keyed by external ids as well as provider ids —
  they survive scan pruning *and* the media server re-creating an item under
  a new id. Protected items also capture external ids now (existing
  protections are backfilled automatically on upgrade).
- **Downgrades run through the server-side job queue** — the same one
  approvals use. The click returns instantly, the sidenav shows
  "Downgrading… file N of M" progress, the batch survives closed tabs and
  container restarts, and no HTTP client can time out during a minutes-long
  file move again. (`POST /api/v1/recommendations/queue` accepts
  `action: "downgrade"`; the synchronous per-item endpoint still exists.)

### Changed

- SQLite now runs in WAL mode with a busy timeout, so the UI stays responsive
  while a scan's write bursts are in flight.

## [0.2.3] - 2026-09-03

### Fixed

- Downgrade completion now survives Plex re-creating the movie record. When a
  downgrade's file swap finishes, Plex deletes the old item (all its files
  vanished) and creates a new one for the replacement — so the provider item
  id changes and the pending downgrade could never be matched to the smaller
  file. Scans now fall back to matching by external ids (TMDB/TVDB/IMDB),
  which survive the re-creation; the settled-item suppression ("don't
  re-suggest what the user dismissed or downgraded") uses the same
  external-id keys.

## [0.2.2] - 2026-09-03

### Fixed

- A downgrade's minutes-long file move is now guarded against concurrent
  requests, the same way approvals are: a client that times out and retries
  while the park step is still running gets a 409 instead of starting a
  second move of the same files.

## [0.2.1] - 2026-09-03

### Fixed

- **Downgrade now actually downgrades.** Live testing against a real Radarr
  showed 0.2.0's flow could never work: Radarr/Sonarr never replace a file
  they already have — even a disallowed higher quality "meets cutoff", so a
  profile switch + search grabs nothing. The flow is now staged and
  reversible: the original files are **parked in Media Purge's recycle bin**
  (restorable for the retention window), then the *arr entry is switched to
  the smaller profile, rescanned so it notices the gap, and searched.
  Restoring from the recycle bin also switches the *arr back to its previous
  quality profile. A stalled attempt can be retried by clicking Downgrade
  again while the item is in "Downgrading". See
  [docs/downgrade.md](docs/downgrade.md).
- Purging a downgrade's parked original no longer credits its size to the
  reclaimed counter — the net saving is credited once, when a scan confirms
  the swap.

### Notes for existing installs

- Additive schema change (two new columns on recycle-bin entries), applied
  automatically on upgrade. An item left stuck in "Downgrading" by 0.2.0 can
  simply be downgraded again after upgrading.

## [0.2.0] - 2026-09-03

### Added

- **Downgrade instead of delete.** Recommendations now offer a third action for
  items managed by Radarr/Sonarr: instead of deleting, switch the entry to a
  smaller quality profile you pick and trigger a search, so the *arr replaces
  the file with a smaller release (e.g. a 40 GB 4K remux → a few-GB 1080p
  encode). Media Purge never touches the files itself; the next scan detects
  the smaller file, marks the recommendation **downgraded**, and credits the
  freed space to the dashboard's reclaimed-storage counter. Configure it under
  **Settings → Integrations → "Downgrade" quality profile** — the action stays
  hidden until a profile is picked, and dry-run mode is honored. See
  [docs/downgrade.md](docs/downgrade.md), including the one rule that matters:
  the chosen profile must **disallow** the item's current quality.
- New recommendation statuses `downgrading` / `downgraded` (filterable on the
  Recommendations page), new activity events `downgrade.requested` /
  `downgrade.completed`, and new API endpoints:
  `POST /api/v1/recommendations/:id/downgrade`,
  `GET /api/v1/integrations/{radarr|sonarr}/quality-profiles`. The bulk
  endpoint accepts the `downgrade` action.
- This changelog, and versioned releases: tagged versions publish
  `ghcr.io/ktordoff13/media-purge:X.Y` / `:X.Y.Z` images and a GitHub Release
  with these notes.
- CI now guards every push and PR: lint, unit tests, an integration suite
  running the full downgrade lifecycle against an in-memory database, a build,
  and an end-to-end smoke test that boots the built API against mock
  Jellyfin/Radarr servers and walks the whole downgrade loop
  (`npm run test:e2e`).

### Notes for existing installs

- No breaking changes — the new settings and statuses apply automatically on
  upgrade, and nothing changes in behavior until you pick a downgrade profile.
  Rolling back to 0.1.x after using the downgrade action is not supported.
- Now that versioned tags exist, consider pinning your container to
  `ghcr.io/ktordoff13/media-purge:0.2` instead of `:latest` so upgrades are
  opt-in.

## [0.1.0] - 2026-08-17

Initial release: Plex & Jellyfin scanning with aggregated all-user play stats,
8 tunable rules + custom rule builder, staged deletion pipeline (dry-run
default, recycle bin, retention window), protected list & `keep` label,
Sonarr/Radarr unmonitor-on-approve, server maintenance tasks, optional local
AI regret check, unraid Community Applications template.
