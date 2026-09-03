#!/usr/bin/env node
/**
 * End-to-end smoke test of the downgrade-instead-of-delete loop against the
 * BUILT api (run `npm run build` first). Boots the real API on a throwaway
 * config dir plus in-process mock Jellyfin and Radarr servers, then walks the
 * whole feature the way a user would:
 *
 *   scan → recommendation → dry-run downgrade (no *arr calls) → real
 *   downgrade (profile switched + search) → the "*arr" imports a smaller
 *   file → rescan → status downgraded, freed bytes credited, no re-suggest.
 *
 * Exits 0 on success, 1 with a FAIL line on the first broken assertion.
 * Runs in CI after the build; locally: `npm run test:e2e`.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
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
    const size = downgraded ? 4.2 * GB : 42 * GB;
    const items =
      isMovie && first
        ? [
            {
              Id: 'jf-matrix',
              Name: 'The Matrix',
              ProductionYear: 1999,
              DateCreated: new Date(Date.now() - 800 * 86_400_000).toISOString(),
              ProviderIds: { Tmdb: '603' },
              Tags: [],
              MediaSources: [
                {
                  Path: '/media/movies/The Matrix (1999)/matrix.mkv',
                  Size: Math.round(size),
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

// ── mock Radarr ──────────────────────────────────────────────────────────────
const movie = { id: 11, title: 'The Matrix', monitored: false, qualityProfileId: 1, tmdbId: 603 };
let profileSwitched = false;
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
      profileSwitched = put.qualityProfileId === 2 && put.monitored === true;
      return send(put);
    }
    if (req.method === 'POST' && u.pathname === '/api/v3/command') {
      if (JSON.parse(body).name === 'MoviesSearch' && profileSwitched) downgraded = true;
      return send({ id: 99, status: 'queued' });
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
const configDir = mkdtempSync(join(tmpdir(), 'media-purge-e2e-'));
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
  rmSync(configDir, { recursive: true, force: true });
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
  check('dry-run makes no movie/command calls to Radarr', !radarrCalls.some((c) => c.path.startsWith('/api/v3/movie') || c.path === '/api/v3/command'));

  await api('PUT', '/settings/general', { dryRun: false, recycleBinDir: join(configDir, 'bin'), retentionDays: 30, scanCron: null });

  const real = await api('POST', `/recommendations/${recId}/downgrade`);
  check('real downgrade reports the profile switch', real.status === 201 && real.json.dryRun === false && real.json.message.includes('HD-1080p'), JSON.stringify(real.json));
  const put = radarrCalls.find((c) => c.method === 'PUT' && c.path === '/api/v3/movie/11');
  check('Radarr movie switched to profile 2 and re-monitored', put?.body.qualityProfileId === 2 && put?.body.monitored === true, JSON.stringify(put?.body));
  check('Radarr search command triggered', radarrCalls.some((c) => c.path === '/api/v3/command' && c.body?.name === 'MoviesSearch'));
  check('recommendation is downgrading', (await api('GET', `/recommendations?status=downgrading&scanId=${recs[0].scanId}`)).json.length === 1);

  // "Radarr" has now imported the 4.2 GB file — the next scan closes the loop
  const scan2 = await scanAndWait();
  check('rescan sees the smaller file', scan2.totalSizeBytes < 5 * GB, `totalSizeBytes=${scan2.totalSizeBytes}`);
  check('recommendation is downgraded', (await api('GET', `/recommendations?status=downgraded&scanId=${recs[0].scanId}`)).json.length === 1);
  check('item is not re-suggested', (await api('GET', '/recommendations?status=open')).json.length === 0);

  const done = (await api('GET', '/activity?type=downgrade.completed&limit=5')).json;
  check('downgrade.completed logged with freed bytes', done.items.length === 1 && Number(done.items[0].bytesFreed) > 37 * GB, JSON.stringify(done.items[0] ?? null));

  const dash = (await api('GET', '/stats/dashboard')).json;
  check('dashboard credits the freed space', dash.spaceSavedBytes > 37 * GB, `spaceSavedBytes=${dash.spaceSavedBytes}`);
} catch (err) {
  console.error(`FAIL ${err.message}`);
  failures += 1;
} finally {
  cleanup();
}

console.log(failures === 0 ? '\ne2e smoke: PASS' : `\ne2e smoke: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
