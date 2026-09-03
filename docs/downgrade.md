# Downgrade instead of delete

Deleting is not the only way to reclaim space. For items managed by Radarr or
Sonarr, Media Purge can ask the *arr to **replace the file with a smaller
release** — a 40 GB 4K remux becomes a few-GB 1080p encode, the movie stays in
your library, and you typically recover 70–85% of the space with zero impact
on anyone who might still watch it.

Media Purge never transcodes or touches the files itself. The whole action is
two Radarr/Sonarr API calls: switch the entry to a smaller quality profile you
chose, and trigger a search. The *arr does the rest through its normal
grab-and-import flow.

## Setup

1. Configure Radarr and/or Sonarr under **Settings → Integrations** as usual
   (URL + API key, integration enabled).
2. In the same card, pick a **"Downgrade" quality profile** — the profile the
   entry is switched to when you hit Downgrade. Use **Load profiles** to pull
   the list from the *arr.
3. A new ⤓ (compress) button appears on open recommendations for that media
   type. It only shows for the types whose *arr has a profile picked.

## The one rule that matters

**The downgrade profile must *disallow* the item's current quality.** Radarr
and Sonarr never replace a file whose quality is still allowed by its profile
— merely being "above cutoff" is not enough. If your 4K remux's quality is
still checked in the target profile, nothing happens.

The easiest approach is a dedicated profile (e.g. "Downgraded — 1080p") that
allows only the sizes you want to end up with (say WEBDL-1080p/Bluray-1080p)
and unchecks all 4K/remux qualities.

## What happens after you click Downgrade

- The *arr entry is switched to the chosen profile and re-monitored, and a
  search is triggered. The recommendation moves to the **Downgrading** status.
- When the *arr grabs and imports a smaller release, it replaces the file.
  Media Purge notices on the **next scan**: the recommendation becomes
  **Downgraded** and the size difference is credited to the dashboard's
  reclaimed-storage counter and the activity log.
- If no matching release exists on your indexers (or the profile still allows
  the current quality), the item simply stays in Downgrading until a later
  scan sees a smaller file. Nothing is ever deleted by this flow.
- Items you downgraded are not re-suggested for deletion by later scans — you
  made a decision about them, same as a dismissal.

Dry-run mode is honored: with dry-run on, the click only logs what would
happen and the recommendation stays open.

## Caveats

- The *arr must be able to match the item (TMDB id for movies, TVDB id for
  shows) and the entry must exist in the *arr.
- Replacement quality depends on what your indexers carry. The *arr's own
  recycle-bin setting (if configured) applies to the file it replaces.
- If the original file is hardlinked to a seeding torrent, replacing it frees
  no space until the seed copy is removed too.
- For shows, the profile applies series-wide, so all episodes get re-searched
  at the lower profile — expect a burst of grabs on a big series.
