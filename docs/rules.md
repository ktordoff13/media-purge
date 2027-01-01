# Cleanup rules reference

Every rule is a pure function over a scanned item's snapshot. Matched rules add **points**; an
item whose total reaches the threshold (25) becomes a recommendation, ranked by score and size.
All thresholds below are the defaults — tune or disable any rule on the **Rules** page; changes
apply from the next scan.

Items are **never** suggested if they are on the protected list, carry the `keep`
label/tag on the media server, or were previously dismissed.

| Rule | Matches when | Default points |
| --- | --- | --- |
| **Never watched, aging** | 0 plays and added > 365 days ago | 40 |
| **Watched long ago** | played, but last play > 730 days ago | 25 |
| **Big and unloved** | > 15 GB and ≤ 1 play | 20 |
| **Duplicate versions** | more than one file version on the server (approving bins all copies) | 30 |
| **Low quality, unwatched** | SD/720p and untouched > 365 days | 15 |
| **Ended & fully watched series** | show over†, ≥ 90% watched, idle > 365 days | 25 |
| **Poorly rated, never watched** | rating < 6.0 and 0 plays | 15 |
| **Growing series nobody watches** | new episode ≤ 90 days ago but unwatched > 365 days | 30 |

† Jellyfin reports ended/continuing directly. Plex doesn't expose it, so a show with no new
episode in 2× the idle threshold is treated as ended.

## Provider differences

| | Plex | Jellyfin |
| --- | --- | --- |
| Play counts / last played | **all users** (server play log) | **all users** (per-user API) |
| Ended/continuing status | inferred (see †) | native |
| Duplicate detection | ✓ | ✓ |
| `keep` label exclusion | Plex labels | Jellyfin tags |

Both providers aggregate play stats across every user of the server. Plex does it by rolling up
the server-wide play history log (`/status/sessions/history/all` — the same data Plex Dash
shows), so "never watched" means never watched by *anyone*. One caveat: that log only covers
plays since the Plex server existed (or since history was last cleared); if the endpoint is
unreachable the scan falls back to the token owner's stats and says so in the API log.

### Running Plex and Jellyfin together

When more than one media source is enabled (for example, both Plex and Jellyfin pointed at the
same media share), scans automatically merge matching items across sources (matching by translated
file path first, then by external IDs — TMDB, TVDB, IMDB):

- **Play counts** are summed across servers and **last played** takes the most recent play on
  either server — watching something on Jellyfin prevents Plex from flagging it as unwatched.
- **Watched episodes** take the highest count, **series status** (`ended`/`continuing`) is filled
  in from whichever server reports it, and **labels/tags** are unioned so a `keep` label on either
  server protects the item.
- **Library totals and recommendations** are deduplicated so the same file on disk is counted and
  suggested once.

## Scoring intuition

Points ≈ how confident the rule is on its own. One strong signal ("never watched for a year",
40) is enough to recommend; weak signals ("SD quality", 15) only surface when they stack with
others. Raise a rule's points to make it more decisive, lower the thresholds to make it more
aggressive.

## Custom rules (condition builder)

Beyond the built-ins, the Rules page lets you compose your own rules: pick fields, operators,
and values, combine them with ALL/ANY, and assign points — they feed the same scoring pipeline
and produce the same explainable reasons ("Play count: 0 = 0; Age (days): 212 > 180").

Available fields include everything in the snapshot plus derived values: age/idle days,
size in GB, **GB per play**, watch progress %, watched episodes %, days since a new episode,
resolution, ratings, library, labels, version count, series status.

Semantics to know:

- **Unknown never matches** — `Audience rating < 6` cannot catch an unrated item.
- **Capability-gated** — a rule using watch progress silently skips items from servers that
  don't report it (Plex without Tautulli), instead of guessing.
- **Preview before you trust it** — the editor's Preview button evaluates the rule against your
  latest scan and shows exactly what it would match and how much space that is.

Custom rules never override the safety valves: protected items, the `keep` label, and previous
dismissals always win.
