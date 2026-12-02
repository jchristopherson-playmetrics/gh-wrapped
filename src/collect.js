import { chunk, mapLimit } from './github.js';

const AUTHORED_PR_FIELDS = `
  id number title url state createdAt mergedAt closedAt
  additions deletions changedFiles headRefName
  repository { nameWithOwner }
  comments { totalCount }
  reviewThreads { totalCount }
  # totalCount ignores itemTypes. filteredCount is the number of force-pushes.
  forcePushes: timelineItems(itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { filteredCount }
  reviews(first: 50) { nodes { author { login } state body submittedAt } }
  files(first: 100) { nodes { path additions deletions } }
  commits(first: 100) {
    totalCount
    nodes { commit { message authoredDate author { user { login } } } }
  }
`;

const REVIEWED_PR_FIELDS = `
  id title url createdAt additions deletions
  repository { nameWithOwner }
  author { login }
  myReviews: reviews(first: 30, author: $login) {
    nodes { state body submittedAt comments { totalCount } }
  }
`;

/**
 * Splits the year into quarters so each search stays under GitHub's 1,000-result cap.
 * @param {number} year
 */
function quarters(year) {
  return [
    [`${year}-01-01`, `${year}-03-31`],
    [`${year}-04-01`, `${year}-06-30`],
    [`${year}-07-01`, `${year}-09-30`],
    [`${year}-10-01`, `${year}-12-31`],
  ];
}

/**
 * Collects the user's PRs, reviews and Actions runs for one year.
 * @param {ReturnType<import('./github.js').createClient>} gh
 * @param {{ login: string, year: number, log: (msg: string) => void }} opts
 */
export async function collectActivity(gh, { login, year, log }) {
  log('Finding your pull requests…');
  const authoredIds = new Set();
  for (const [from, to] of quarters(year)) {
    const items = await gh.searchIssues(`author:${login} type:pr created:${from}..${to}`);
    items.forEach((item) => authoredIds.add(item.node_id));
  }

  log('Finding the pull requests you reviewed…');
  const reviewedIds = new Set();
  for (const [from, to] of quarters(year)) {
    const items = await gh.searchIssues(`reviewed-by:${login} -author:${login} type:pr updated:${from}..${to}`);
    items.forEach((item) => reviewedIds.add(item.node_id));
  }

  log(`Reading ${authoredIds.size} of your pull requests…`);
  const authored = await fetchNodes(gh, [...authoredIds], 15, AUTHORED_PR_FIELDS, {});

  log(`Reading your reviews on ${reviewedIds.size} pull requests…`);
  const reviewed = await fetchNodes(gh, [...reviewedIds], 40, REVIEWED_PR_FIELDS, { login }, '$login: String!');

  const repos = [...new Set(authored.map((pr) => pr.repository.nameWithOwner))];
  log(`Reading your GitHub Actions runs in ${repos.length} repos…`);
  const runs = (await mapLimit(repos, 3, (repo) => fetchRuns(gh, repo, login, year))).flat();

  return { authored, reviewed, runs };
}

/**
 * @param {ReturnType<import('./github.js').createClient>} gh
 * @param {string[]} ids
 * @param {number} batchSize
 * @param {string} fields
 * @param {Record<string, unknown>} vars
 * @param {string} [extraParams]
 */
async function fetchNodes(gh, ids, batchSize, fields, vars, extraParams = '') {
  const params = ['$ids: [ID!]!', extraParams].filter(Boolean).join(', ');
  const query = `query(${params}) { nodes(ids: $ids) { ... on PullRequest { ${fields} } } }`;
  const batches = await mapLimit(chunk(ids, batchSize), 2, async (batch) => {
    const data = await gh.graphql(query, { ids: batch, ...vars });
    return data.nodes.filter(Boolean);
  });
  return batches.flat();
}

/**
 * Reads runs a month at a time because the runs endpoint caps each query at 1,000 results.
 * @param {ReturnType<import('./github.js').createClient>} gh
 * @param {string} repo
 * @param {string} login
 * @param {number} year
 */
async function fetchRuns(gh, repo, login, year) {
  const runs = [];
  for (let month = 1; month <= 12; month++) {
    const start = `${year}-${String(month).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    if (new Date(start) > new Date()) break;
    for (let page = 1; page <= 10; page++) {
      let data;
      try {
        data = await gh.request(`/repos/${repo}/actions/runs`, {
          query: { actor: login, created: `${start}..${end}`, per_page: 100, page },
        });
      } catch {
        // Actions may be off or hidden for this repo. That's fine for a Wrapped.
        return runs;
      }
      for (const run of data.workflow_runs) {
        runs.push({
          repo,
          name: run.name,
          event: run.event,
          actor: run.triggering_actor?.login ?? run.actor?.login,
          conclusion: run.conclusion,
          attempt: run.run_attempt,
          createdAt: run.created_at,
          startedAt: run.run_started_at,
          updatedAt: run.updated_at,
        });
      }
      if (data.workflow_runs.length < 100) break;
    }
  }
  return runs;
}
