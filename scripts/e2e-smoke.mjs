#!/usr/bin/env node
/**
 * End-to-end smoke test of the downgrade-instead-of-delete loop against the
 * BUILT api (run `npm run build` first). Boots the real API on a throwaway
 * config dir plus in-process mock Jellyfin and Radarr servers, then walks the
 * whole feature the way a user would:
 *
 *   scan → recommendation → dry-run downgrade (no *arr calls, no file moved)
 *   → real downgrade (original parked in the recycle bin, profile switched,
 *   rescan + search) → the "*arr" imports a smaller file → rescan → status
 *   downgraded, freed bytes credited, no re-suggest → purging the parked
 *   original credits nothing further.
 *
 * The Radarr mock models the real thing's crucial behavior: it NEVER grabs a
 * replacement while it still has a file — its RescanMovie command re-checks
 * the disk, and only a search after the file is gone results in an "import".
 *
 * Exits 0 on success, 1 with a FAIL line on the first broken assertion.
 * Runs in CI after the build; locally: `npm run test:e2e`.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_MAIN = join(ROOT, 'apps/api/dist/main.js');
const JF_PORT = 18096;
const RADARR_PORT = 17878;
const API_PORT = 13000;
const BASE = `http://127.0.0.1:${API_PORT}/api/v1`;
const GB = 1024 ** 3;

// ── real files the API will move around ─────────────────────────────────────
const work = mkdtempSync(join(tmpdir(), 'media-purge-e2e-'));
const configDir = join(work, 'config');
const mediaDir = join(work, 'media');
const binDir = join(work, 'bin');
for (const d of [configDir, mediaDir, binDir]) mkdirSync(d, { recursive: true });
const path4k = join(mediaDir, 'The Matrix (1999) Bluray-2160p.mkv');
const path1080 = join(mediaDir, 'The Matrix (1999) Bluray-1080p.mkv');
writeFileSync(path4k, 'pretend this is 42 GB of remux');

// ── shared mock state ────────────────────────────────────────────────────────
let downgraded = false; // flips when "Radarr" imports the smaller release
const radarrCalls = [];

// ── mock Jellyfin ────────────────────────────────────────────────────────────
const jellyfin = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (obj) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(obj));
  };
  if (u.pathname === '/System/Info') return send({ ServerName: 'MockFin', Version: '10.9.0' });
  if (u.pathname === '/Library/MediaFolders')
    return send({ Items: [{ Id: 'lib1', Name: 'Movies', CollectionType: 'movies' }] });
  if (u.pathname === '/Users') return send([{ Id: 'u1', Name: 'user' }]);
  if (u.pathname === '/Items') {
    const isMovie = u.searchParams.get('IncludeItemTypes') === 'Movie';
    const first = Number(u.searchParams.get('StartIndex') ?? 0) === 0;
    const items =
      isMovie && first
        ? [
            {
              // a new Id after the swap models Plex re-creating the record
              Id: downgraded ? 'jf-matrix-recreated' : 'jf-matrix',
              Name: 'The Matrix',
              ProductionYear: 1999,
              DateCreated: new Date(Date.now() - 800 * 86400000).toISOString(),
              ProviderIds: { Tmdb: '603' },
              Tags: [],
              MediaSources: [
                {
                  Path: downgraded ? path1080 : path4k,
                  Size: Math.round((downgraded ? 4.2 : 42) * GB),
                  MediaStreams: [{ Type: 'Video', Height: downgraded ? 1080 : 2160 }],
                },
              ],
              UserData: { PlayCount: 0, Played: false },
            },
          ]
        : [];
    return send({ Items: items, TotalRecordCount: isMovie ? 1 : 0 });
  }
  res.statusCode = 404;
  send({});
});

// ── mock Radarr — models "never downgrade an existing file" ─────────────────
const movie = { id: 11, title: 'The Matrix', monitored: false, qualityProfileId: 1, tmdbId: 603 };
let hasFile = true; // Radarr's DB view of the file; updated only by RescanMovie
const radarr = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (obj) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(obj));
    };
    radarrCalls.push({ method: req.method, path: u.pathname, body: body ? JSON.parse(body) : null });
    if (u.pathname === '/api/v3/system/status') return send({ appName: 'Radarr', version: 'mock' });
    if (u.pathname === '/api/v3/qualityprofile')
      return send([
        { id: 1, name: '4K Remux' },
        { id: 2, name: 'HD-1080p' },
      ]);
    if (u.pathname === '/api/v3/movie') return send(u.searchParams.get('tmdbId') === '603' ? [movie] : []);
    if (req.method === 'PUT' && u.pathname === '/api/v3/movie/11') {
      const put = JSON.parse(body);
      movie.qualityProfileId = put.qualityProfileId;
      movie.monitored = put.monitored;
      return send(put);
    }
    if (u.pathname.startsWith('/api/v3/command/')) return send({ id: 50, status: 'completed' });
    if (req.method === 'POST' && u.pathname === '/api/v3/command') {
      const cmd = JSON.parse(body);
      if (cmd.name === 'RescanMovie') hasFile = existsSync(path4k) || existsSync(path1080);
      if (cmd.name === 'MoviesSearch') {
        if (hasFile) {
          // the real Radarr rejection: "existing file meets cutoff"
          console.log('  [mock radarr] search rejected — movie still has a file');
        } else if (movie.qualityProfileId === 2 && movie.monitored) {
          writeFileSync(path1080, 'pretend this is 4.2 GB of 1080p');
          hasFile = true;
          downgraded = true;
          console.log('  [mock radarr] grabbed + imported a 1080p release');
        }
      }
      return send({ id: 50, name: cmd.name, status: 'queued' });
    }
    res.statusCode = 404;
    send({});
  });
});

// ── helpers ──────────────────────────────────────────────────────────────────
let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failures += 1;
}
async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
async function scanAndWait() {
  await api('POST', '/scans');
  for (let i = 0; i < 60; i++) {
    const { json } = await api('GET', '/scans/latest');
    if (json.scan && !json.running && json.scan.status !== 'running') return json.scan;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('scan did not finish');
}

// ── run ──────────────────────────────────────────────────────────────────────
if (!existsSync(API_MAIN)) {
  console.error(`FAIL apps/api/dist/main.js not found — run 'npm run build' first`);
  process.exit(1);
}
jellyfin.listen(JF_PORT);
radarr.listen(RADARR_PORT);
const apiProc = spawn(process.execPath, [API_MAIN], {
  env: { ...process.env, CONFIG_DIR: configDir, PORT: String(API_PORT) },
  stdio: 'ignore',
});

function cleanup() {
  apiProc.kill();
  jellyfin.close();
  radarr.close();
  rmSync(work, { recursive: true, force: true });
}

try {
  // wait for the API
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    up = await fetch(`${BASE}/health`).then((r) => r.ok).catch(() => false);
    if (!up) await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) throw new Error('API did not come up');

  await api('POST', '/sources', {
    name: 'MockFin',
    type: 'jellyfin',
    baseUrl: `http://127.0.0.1:${JF_PORT}`,
    token: 'tok',
    enabled: true,
  });

  const arr = {
    enabled: true,
    baseUrl: `http://127.0.0.1:${RADARR_PORT}`,
    apiKey: 'k',
    removeOnApproval: false,
    downgradeProfileId: null,
    downgradeProfileName: null,
  };
  await api('PUT', '/settings/radarr', arr);

  const profiles = await api('GET', '/integrations/radarr/quality-profiles');
  check('quality-profiles endpoint lists Radarr profiles', profiles.json?.ok === true && profiles.json.profiles.length === 2, JSON.stringify(profiles.json));

  await api('PUT', '/settings/radarr', { ...arr, downgradeProfileId: 2, downgradeProfileName: 'HD-1080p' });

  const scan1 = await scanAndWait();
  check('scan finds the 42 GB movie', scan1.itemCount === 1 && scan1.recommendationCount === 1, JSON.stringify(scan1));

  const recs = (await api('GET', '/recommendations?status=open')).json;
  check('recommendation is open', recs.length === 1 && recs[0].status === 'open');
  const recId = recs[0].id;

  // fresh installs default to dry-run: the click must be a no-op
  const dry = await api('POST', `/recommendations/${recId}/downgrade`);
  check('dry-run downgrade is simulated', dry.json?.dryRun === true, JSON.stringify(dry.json));
  check('dry-run moves no file and calls no Radarr movie/command API', existsSync(path4k) && !radarrCalls.some((c) => c.path.startsWith('/api/v3/movie') || c.path === '/api/v3/command'));

  await api('PUT', '/settings/general', { dryRun: false, recycleBinDir: binDir, retentionDays: 30, scanCron: null });

  // the UI path: downgrade through the server-side job queue
  const q = await api('POST', '/recommendations/queue', { ids: [recId], action: 'downgrade' });
  check('downgrade lands in the job queue', q.json.pendingIds.includes(recId) || q.json.active, JSON.stringify(q.json));
  for (let i = 0; i < 120; i++) {
    const { json } = await api('GET', '/recommendations/queue');
    if (!json.active) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const jobState = await api('GET', '/recommendations/queue');
  check('queue drained without failures', jobState.json.active === false && jobState.json.failed === 0, JSON.stringify(jobState.json));
  check('original 4K file left the library into the bin', !existsSync(path4k), 'file still in media dir');
  const put = radarrCalls.find((c) => c.method === 'PUT' && c.path === '/api/v3/movie/11');
  check('Radarr movie switched to profile 2 and re-monitored', put?.body.qualityProfileId === 2 && put?.body.monitored === true, JSON.stringify(put?.body));
  const cmds = radarrCalls.filter((c) => c.method === 'POST' && c.path === '/api/v3/command').map((c) => c.body.name);
  check('Radarr rescanned before searching', cmds.join(',') === 'RescanMovie,MoviesSearch', cmds.join(','));
  check('"Radarr" imported a 1080p replacement', existsSync(path1080), 'no 1080p file appeared');
  check('recommendation is downgrading', (await api('GET', `/recommendations?status=downgrading&scanId=${recs[0].scanId}`)).json.length === 1);

  const bin = (await api('GET', '/recycle-bin')).json;
  check('bin entry is a restorable downgrade parking', bin.length === 1 && bin[0].status === 'binned', JSON.stringify(bin.map((b) => b.status)));

  // the next scan closes the loop
  const scan2 = await scanAndWait();
  check('rescan sees the smaller file', scan2.totalSizeBytes < 5 * GB, `totalSizeBytes=${scan2.totalSizeBytes}`);
  check('recommendation is downgraded', (await api('GET', `/recommendations?status=downgraded&scanId=${recs[0].scanId}`)).json.length === 1);
  check('item is not re-suggested', (await api('GET', '/recommendations?status=open')).json.length === 0);

  const done = (await api('GET', '/activity?type=downgrade.completed&limit=5')).json;
  check('downgrade.completed logged with net freed bytes', done.items.length === 1 && Number(done.items[0].bytesFreed) > 37 * GB, JSON.stringify(done.items[0] ?? null));

  const dash = (await api('GET', '/stats/dashboard')).json;
  check('dashboard credits the freed space', dash.spaceSavedBytes > 37 * GB, `spaceSavedBytes=${dash.spaceSavedBytes}`);

  // purging the parked original must not double-count the saving
  await api('POST', `/recycle-bin/${bin[0].id}/purge`);
  const dashAfter = (await api('GET', '/stats/dashboard')).json;
  check('purging the parked original credits nothing further', dashAfter.spaceSavedBytes === dash.spaceSavedBytes, `before=${dash.spaceSavedBytes} after=${dashAfter.spaceSavedBytes}`);
} catch (err) {
  console.error(`FAIL ${err.message}`);
  failures += 1;
} finally {
  cleanup();
}

console.log(failures === 0 ? '\ne2e smoke: PASS' : `\ne2e smoke: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
