#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { collectActivity } from './collect.js';
import { createClient, ghToken } from './github.js';
import { collectIncidents } from './incidents.js';
import { renderHtml } from './render.js';
import { buildStats } from './stats.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'gh-wrapped');
const INCIDENT_TTL_MS = 12 * 60 * 60 * 1000;
// Bump when collectActivity's output shape changes so older caches are refetched.
const ACTIVITY_VERSION = 2;
const FALLBACK_REPO = 'jchristopherson-playmetrics/gh-wrapped';

const HELP = `gh wrapped — your year on GitHub, Wrapped-style

Usage: gh wrapped [options]

Options:
  --year <yyyy>    Year to wrap (default: this year)
  --user <login>   Wrap someone else's public-to-you activity
  --out <file>     Where to write the HTML (default: ~/.cache/gh-wrapped/)
  --refresh        Ignore cached data and fetch everything again
  --no-open        Write the file without opening a browser
  -h, --help       Show this help
`;

async function main() {
  const { values } = parseArgs({
    options: {
      year: { type: 'string' },
      user: { type: 'string' },
      out: { type: 'string' },
      refresh: { type: 'boolean', default: false },
      open: { type: 'boolean', default: true },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowNegative: true,
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }

  const year = values.year ? Number(values.year) : new Date().getFullYear();
  if (!Number.isInteger(year) || year < 2008) throw new Error(`"${values.year}" is not a year GitHub has seen.`);

  const gh = createClient(ghToken(), log);
  const me = await gh.request('/user');
  const login = values.user ?? me.login;
  const profile = values.user ? await gh.request(`/users/${login}`) : me;

  await mkdir(CACHE_DIR, { recursive: true });
  const activityPath = join(CACHE_DIR, `${login}-${year}.v${ACTIVITY_VERSION}.json`);
  const incidentPath = join(CACHE_DIR, `incidents-${year}.json`);

  log(`Wrapping ${year} for ${login}.`);
  const activity = await cached(activityPath, values.refresh, Infinity, () => collectActivity(gh, { login, year, log }));
  const incidents = await cached(incidentPath, values.refresh, INCIDENT_TTL_MS, () => collectIncidents({ year, log }));

  log('Crunching the numbers…');
  const stats = buildStats({ login, name: profile.name, avatarUrl: profile.avatar_url, year, activity, incidents });
  stats.installCommand = `gh extension install ${extensionRepo()} && gh wrapped`;

  const template = await readFile(join(ROOT, 'template', 'wrapped.html'), 'utf8');
  const outPath = resolve(values.out ?? join(CACHE_DIR, `wrapped-${login}-${year}.html`));
  await writeFile(outPath, renderHtml(template, stats));
  log(`Done! ${outPath}`);

  if (values.open) openFile(outPath);
}

/**
 * Returns the cached JSON at path or builds, saves and returns it.
 * @template T
 * @param {string} path
 * @param {boolean} refresh
 * @param {number} ttlMs
 * @param {() => Promise<T>} build
 * @returns {Promise<T>}
 */
async function cached(path, refresh, ttlMs, build) {
  if (!refresh) {
    try {
      const info = await stat(path);
      if (Date.now() - info.mtimeMs < ttlMs) return JSON.parse(await readFile(path, 'utf8'));
    } catch {
      // No cache yet.
    }
  }
  const data = await build();
  await writeFile(path, JSON.stringify(data));
  return data;
}

/** Names the repo this copy was installed from so the share card points people to it. */
function extensionRepo() {
  try {
    const url = execFileSync('git', ['-C', ROOT, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    // Take the last two path parts. A remote like ssh://git@ssh.github.com:443/owner/repo has a port in front.
    const match = url.match(/([^/:]+\/[^/]+?)(?:\.git)?\/?$/);
    if (match) return match[1];
  } catch {
    // Not a git checkout.
  }
  return FALLBACK_REPO;
}

/** @param {string} path */
function openFile(path) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  execFile(command, [path], () => {});
}

/** @param {string} msg */
function log(msg) {
  process.stderr.write(`\x1b[35m✦\x1b[0m ${msg}\n`);
}

main().catch((err) => {
  process.stderr.write(`\x1b[31m✖ ${err.message}\x1b[0m\n`);
  process.exit(1);
});
