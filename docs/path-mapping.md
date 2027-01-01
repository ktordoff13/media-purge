# Path mapping — the one setting you must get right

Media Purge deletes files through **its own** filesystem, but your media server reports paths
in **its** container's namespace. On unraid these rarely match.

## Example

| Where | How the share is mounted |
| --- | --- |
| unraid host | `/mnt/user/media` |
| Plex container | `/mnt/user/media` → `/data` |
| Media Purge container | `/mnt/user/media` → `/media` |

Plex reports `Movie.mkv` as `/data/movies/Movie.mkv`. Media Purge must translate that to
`/media/movies/Movie.mkv` before it can move the file.

**Settings → Path mappings → add:** `from: /data` → `to: /media`. Longest matching prefix wins,
so you can have both `/data` → `/media` and `/data/kids` → `/kids-media`.

If both containers mount the share at the identical path, leave mappings empty.

## Safety check

On approval, Media Purge verifies the item's files are actually reachable before touching
anything. If none are found you get an error pointing here instead of a bogus "deleted" — a
wrong mapping can never silently delete the wrong file, but a *technically valid* mapping that
points at the wrong tree could. Test with dry-run mode on (the default) and read the activity
log's `[DRY RUN]` entries to confirm the resolved paths look right before going live.

## Recycle bin placement

**Always keep the recycle bin inside the same Docker mount as your media** — the default is
`/media/.media-purge-bin` (with `.plexignore` and `.ignore` automatically created so Plex and
Jellyfin ignore it).

### Why a separate `/recycle-bin` Docker mount makes moves painfully slow

In Linux, `rename()` across **two separate Docker bind mounts** (e.g. `-v /mnt/user/media:/media`
and `-v /mnt/user/media/.media-purge-bin:/recycle-bin`) **always fails with `EXDEV`** — even when
both paths point to the exact same unraid share and the exact same physical disk. The kernel
rejects the rename before unraid's `shfs` ever sees it, forcing a slow full-file copy + delete
for every single file.

When the recycle bin lives at **`/media/.media-purge-bin`** inside the single `/media` mount:
- Linux passes `rename()` directly to unraid's `shfs` (or your host filesystem).
- `shfs` creates the target folder on the file's own physical disk and performs an **instant
  atomic rename** — even across a multi-disk unraid array. Moving a 50 GB remux or a 50-episode
  show takes milliseconds instead of minutes.

**Upgrading from an older install that used `/recycle-bin`:**
1. Wait until any items currently in your Recycle Bin are restored or purged (or keep the old
   `/recycle-bin` mount attached until they clear).
2. In **Settings → General**, change **Recycle bin directory** to `/media/.media-purge-bin` and
   save.
3. Once old bin entries are gone, you can remove the extra `/recycle-bin` mount from your
   container config.
