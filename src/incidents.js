import { mapLimit } from './github.js';

const STATUS = 'https://www.githubstatus.com';

/**
 * Reads every incident from githubstatus.com that started in the given year.
 * @param {{ year: number, log: (msg: string) => void }} opts
 */
export async function collectIncidents({ year, log }) {
  log('Reading githubstatus.com history…');
  const codes = [];
  for (let page = 1; page <= 20; page++) {
    const history = await getJson(`${STATUS}/history.json?page=${page}`);
    const months = history.months ?? [];
    if (months.length === 0) break;
    for (const month of months) {
      if (month.year === year) codes.push(...month.incidents.map((incident) => incident.code));
    }
    if (months.some((month) => month.year < year)) break;
  }

  log(`Reading ${codes.length} GitHub incidents…`);
  const incidents = await mapLimit(codes, 6, async (code) => {
    try {
      const { incident } = await getJson(`${STATUS}/api/v2/incidents/${code}.json`);
      return {
        name: incident.name,
        impact: incident.impact,
        url: incident.shortlink,
        startedAt: incident.started_at ?? incident.created_at,
        resolvedAt: incident.resolved_at ?? incident.updated_at,
        components: (incident.components ?? []).map((component) => component.name),
      };
    } catch {
      return null;
    }
  });
  return incidents.filter((incident) => incident && new Date(incident.startedAt).getUTCFullYear() === year);
}

/** @param {string} url */
async function getJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'gh-wrapped' } });
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res.json();
}
