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

// Check runs cover every CI provider that reports to GitHub: Actions, Google Cloud Build, CircleCI and so on.
const CHECK_FIELDS = `
  id
  commits(first: 100) {
    nodes {
      commit {
        oid
        checkSuites(first: 8) {
          nodes {
            app { slug name }
            checkRuns(first: 25) { nodes { name startedAt completedAt conclusion } }
          }
        }
      }
    }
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
 * Collects the user's PRs, reviews and CI checks for one year.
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

  log(`Reading the CI checks on your pull requests…`);
  const checks = await collectChecks(gh, authored);

  return { authored, reviewed, checks };
}

/**
 * Returns one entry per pushed commit that ran checks.
 * @param {ReturnType<import('./github.js').createClient>} gh
 * @param {any[]} prs
 */
async function collectChecks(gh, prs) {
  const byId = new Map(prs.map((pr) => [pr.id, pr]));
  const nodes = await fetchNodes(gh, prs.map((pr) => pr.id), 5, CHECK_FIELDS, {});
  const pushes = [];
  for (const node of nodes) {
    const pr = byId.get(node.id);
    for (const { commit } of node.commits.nodes) {
      const runs = commit.checkSuites.nodes.flatMap((suite) =>
        suite.checkRuns.nodes.map((run) => ({ app: suite.app?.slug ?? 'unknown', appName: suite.app?.name ?? 'Unknown', ...run })),
      );
      if (runs.length === 0) continue;
      pushes.push({ pr: { title: pr.title, url: pr.url, repo: pr.repository.nameWithOwner }, oid: commit.oid, runs });
    }
  }
  return pushes;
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
