import { execFileSync } from 'node:child_process';

const API = 'https://api.github.com';
const SEARCH_GAP_MS = 2500;
const MAX_ATTEMPTS = 6;

/**
 * Reads the token gh already holds so nobody has to make a new one.
 * @returns {string}
 */
export function ghToken() {
  if (process.env.GH_WRAPPED_TOKEN) return process.env.GH_WRAPPED_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('Could not read a token from gh. Run `gh auth login` first.');
  }
}

/**
 * @param {string} token
 * @param {(msg: string) => void} log
 */
export function createClient(token, log) {
  let lastSearchAt = 0;

  /**
   * @param {string} path
   * @param {{ method?: string, body?: unknown, query?: Record<string, string | number> }} [opts]
   * @returns {Promise<any>}
   */
  async function request(path, opts = {}) {
    const url = new URL(path.startsWith('http') ? path : API + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) url.searchParams.set(key, String(value));

    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'gh-wrapped',
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      if (res.ok) return res.json();

      const text = await res.text();
      const limited = res.status === 429 || (res.status === 403 && /rate limit/i.test(text));
      const retryable = limited || res.status >= 500;
      if (!retryable || attempt >= MAX_ATTEMPTS) {
        throw new Error(`GitHub ${res.status} for ${url.pathname}: ${text.slice(0, 300)}`);
      }
      const waitMs = retryWait(res.headers, attempt);
      log(`GitHub asked us to slow down. Waiting ${Math.ceil(waitMs / 1000)}s…`);
      await sleep(waitMs);
    }
  }

  /**
   * Runs an issue search and returns every item, up to GitHub's 1,000-result cap per query.
   * @param {string} q
   * @returns {Promise<any[]>}
   */
  async function searchIssues(q) {
    const items = [];
    for (let page = 1; page <= 10; page++) {
      await paceSearch();
      const data = await request('/search/issues', { query: { q, per_page: 100, page } });
      items.push(...data.items);
      if (data.items.length < 100) break;
    }
    return items;
  }

  async function paceSearch() {
    const wait = lastSearchAt + SEARCH_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSearchAt = Date.now();
  }

  /**
   * @param {string} query
   * @param {Record<string, unknown>} variables
   * @returns {Promise<any>}
   */
  async function graphql(query, variables) {
    const res = await request('/graphql', { method: 'POST', body: { query, variables } });
    // Inaccessible nodes come back as null with an error. The rest of the batch is still good.
    if (!res.data) throw new Error(`GraphQL failed: ${JSON.stringify(res.errors).slice(0, 300)}`);
    return res.data;
  }

  return { request, searchIssues, graphql };
}

/**
 * @param {Headers} headers
 * @param {number} attempt
 */
function retryWait(headers, attempt) {
  const retryAfter = Number(headers.get('retry-after'));
  if (retryAfter > 0) return retryAfter * 1000;
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (headers.get('x-ratelimit-remaining') === '0' && reset > 0) {
    return Math.max(1000, reset * 1000 - Date.now() + 1000);
  }
  return Math.min(60_000 * attempt, 180_000);
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Maps items through fn with at most `limit` calls in flight.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
export function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
