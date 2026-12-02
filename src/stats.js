const BOT = /\[bot\]$|^(dependabot|copilot|github-actions|renovate)/i;
const GENERATED = /(^|\/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml|go\.sum|Gemfile\.lock|composer\.lock)$|\.snap$|\.min\.(js|css)$/;
const BUG = /\b(bug|bugs|fix|fixes|fixed|hotfix|broken|crash|error|regression|500|oops)\b/i;
const STUCK_RUN_MINUTES = 180;
const ATTEMPT_GAP_MS = 2 * 60 * 1000;
const RED = new Set(['failure', 'timed_out', 'startup_failure']);
const STOPWORDS = new Set(
  'the and for with from into this that when then than not are was were use uses using add adds added update updates updated make makes change changes remove removes removed set sets get gets via its it’s our out all any per one off too can now new more only also just has have had but use adding updating removing changing making using moving'.split(' '),
);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const LANGUAGES = /** @type {Record<string, string>} */ ({
  go: 'Go', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
  vue: 'Vue', py: 'Python', rb: 'Ruby', java: 'Java', kt: 'Kotlin', swift: 'Swift', rs: 'Rust', php: 'PHP', cs: 'C#',
  c: 'C', h: 'C', cpp: 'C++', sql: 'SQL', sh: 'Shell', bash: 'Shell', zsh: 'Shell', yml: 'YAML', yaml: 'YAML',
  json: 'JSON', md: 'Markdown', mdx: 'Markdown', html: 'HTML', tmpl: 'Go templates', gohtml: 'Go templates',
  css: 'CSS', scss: 'SCSS', sass: 'SCSS', less: 'CSS', toml: 'TOML', tf: 'Terraform', proto: 'Protobuf',
  graphql: 'GraphQL', gql: 'GraphQL', svg: 'SVG', xml: 'XML', csv: 'CSV', txt: 'Plain text', mod: 'Go modules',
  dockerfile: 'Docker', makefile: 'Make', ini: 'INI', env: 'dotenv', lua: 'Lua', ex: 'Elixir', dart: 'Dart',
});

/**
 * Turns raw GitHub data into the numbers each slide shows.
 * @param {{ login: string, name: string | null, avatarUrl: string, year: number,
 *   activity: { authored: any[], reviewed: any[], checks: any[] }, incidents: any[] }} input
 */
export function buildStats({ login, name, avatarUrl, year, activity, incidents }) {
  const inYear = (/** @type {string} */ iso) => iso && new Date(iso).getFullYear() === year;
  const prs = activity.authored;
  // Line counts read only merged PRs. A closed PR is often a bad merge or an abandoned attempt.
  const merged = prs.filter((pr) => pr.mergedAt);
  const commits = myCommits(prs, login, inYear);
  const myReviews = activity.reviewed.flatMap((pr) =>
    pr.myReviews.nodes.filter((review) => inYear(review.submittedAt)).map((review) => ({ ...review, pr })),
  );
  const checkRuns = flattenChecks(activity.checks ?? [], inYear);

  const events = [
    ...commits.map((c) => new Date(c.authoredDate)),
    ...prs.map((pr) => new Date(pr.createdAt)),
    ...myReviews.map((review) => new Date(review.submittedAt)),
  ];

  const totals = buildTotals(prs, merged, commits, myReviews);
  const ci = buildCi(checkRuns);
  const people = buildPeople(prs, myReviews, login);
  const rhythm = buildRhythm(events, commits);
  const words = buildWords(commits);
  const outages = buildOutages(incidents, [...events, ...checkRuns.map((run) => new Date(run.startedAt))], checkRuns);

  return {
    year,
    login,
    name: name || login,
    avatarUrl,
    generatedAt: new Date().toISOString(),
    totals,
    ci,
    languages: buildLanguages(merged),
    people,
    anthem: buildAnthem(merged),
    rhythm,
    words,
    outages,
    favoriteBug: buildFavoriteBug(prs),
    hits: buildHits(merged),
    aura: buildAura({ prs, merged, commits, myReviews, ci, totals, rhythm }),
  };
}

/**
 * Keeps the user's own commits from their PRs, once each.
 * @param {any[]} prs
 * @param {string} login
 * @param {(iso: string) => boolean} inYear
 */
function myCommits(prs, login, inYear) {
  const seen = new Map();
  for (const pr of prs) {
    for (const { commit } of pr.commits.nodes) {
      const author = commit.author?.user?.login;
      if (author && author !== login) continue;
      if (!inYear(commit.authoredDate) || /^Merge (branch|remote-tracking|pull request)/.test(commit.message)) continue;
      seen.set(`${commit.authoredDate}|${commit.message}`, { ...commit, repo: pr.repository.nameWithOwner });
    }
  }
  return [...seen.values()];
}

/**
 * @param {any[]} prs
 * @param {any[]} merged
 * @param {any[]} commits
 * @param {any[]} myReviews
 */
function buildTotals(prs, merged, commits, myReviews) {
  const repoCounts = countBy(prs, (pr) => pr.repository.nameWithOwner);
  const additions = sum(merged, (pr) => pr.additions);
  const deletions = sum(merged, (pr) => pr.deletions);
  return {
    prsOpened: prs.length,
    prsMerged: merged.length,
    commits: commits.length,
    reviews: myReviews.length,
    prsReviewed: new Set(myReviews.map((review) => review.pr.id)).size,
    approvals: myReviews.filter((review) => review.state === 'APPROVED').length,
    silentApprovals: myReviews.filter((review) => review.state === 'APPROVED' && !review.body.trim()).length,
    additions,
    deletions,
    forcePushes: sum(prs, (pr) => pr.forcePushes.filteredCount),
    repos: top(repoCounts, 5).map(([repo, count]) => ({ repo, count })),
  };
}

/**
 * Flattens the check runs on the user's pushes into one list, without bot runs or skipped checks.
 * @param {any[]} pushes
 * @param {(iso: string) => boolean} inYear
 */
function flattenChecks(pushes, inYear) {
  return pushes.flatMap((push) =>
    push.runs
      .filter((run) => run.startedAt && run.completedAt && inYear(run.startedAt))
      .map((run) => ({ ...run, conclusion: (run.conclusion ?? '').toLowerCase(), pr: push.pr, oid: push.oid })),
  );
}

/** @param {any} run */
function runMinutes(run) {
  return Math.max(0, (Date.parse(run.completedAt) - Date.parse(run.startedAt)) / 60000);
}

/** @param {any} run */
function isCopilotRun(run) {
  return /copilot/i.test(run.name) || /copilot/i.test(run.app) || run.name === 'Agent';
}

/** @param {any} run */
function countsAsWaiting(run) {
  // A run "open" for hours was stuck or awaiting approval, not running.
  return !isCopilotRun(run) && run.app !== 'dependabot' && run.conclusion !== 'skipped' &&
    runMinutes(run) > 0 && runMinutes(run) <= STUCK_RUN_MINUTES;
}

/**
 * Splits one commit's runs into attempts. Re-running checks later on the same commit starts a new attempt.
 * @param {any[]} runs
 */
function attempts(runs) {
  const sorted = [...runs].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const groups = [];
  for (const run of sorted) {
    const current = groups.at(-1);
    if (current && Date.parse(run.startedAt) <= current.end + ATTEMPT_GAP_MS) {
      current.runs.push(run);
      current.end = Math.max(current.end, Date.parse(run.completedAt));
    } else {
      groups.push({ start: Date.parse(run.startedAt), end: Date.parse(run.completedAt), runs: [run] });
    }
  }
  return groups;
}

/** @param {any[]} checkRuns */
function buildCi(checkRuns) {
  const copilot = checkRuns.filter(isCopilotRun);
  const runs = checkRuns.filter(countsAsWaiting);
  if (runs.length === 0) return null;

  // Checks run in parallel, so a push's wait is first start to last finish, not the sum of every check.
  const byCommit = groupBy(runs, (run) => run.oid);
  const waits = [...byCommit.values()].flatMap((commitRuns) =>
    attempts(commitRuns).map((group, i) => ({ ...group, minutes: (group.end - group.start) / 60000, rerun: i > 0 })),
  );
  const minutes = sum(waits, (wait) => wait.minutes);
  const longest = waits.reduce((a, b) => (b.minutes > a.minutes ? b : a));
  const slowestCheck = longest.runs.reduce((a, b) => (runMinutes(b) > runMinutes(a) ? b : a));
  const sortedWaits = waits.map((wait) => wait.minutes).sort((a, b) => a - b);

  const decided = runs.filter((run) => run.conclusion !== 'neutral');
  const green = decided.filter((run) => run.conclusion === 'success').length;
  const red = decided.filter((run) => RED.has(run.conclusion)).length;
  const greenPct = decided.length ? Math.round((green / decided.length) * 100) : 0;
  const providers = [...groupBy(runs, (run) => run.appName)].map(([name, list]) => ({
    name,
    runs: list.length,
    hours: Math.round(sum(list, runMinutes) / 60),
  })).sort((a, b) => b.runs - a.runs);

  return {
    pushes: waits.length,
    runs: runs.length,
    minutes: Math.round(minutes),
    workdays: Math.round((minutes / 480) * 10) / 10,
    medianMinutes: Math.round(sortedWaits[Math.floor(sortedWaits.length / 2)]),
    green,
    red,
    cancelled: decided.filter((run) => run.conclusion === 'cancelled').length,
    greenPct,
    reruns: waits.filter((wait) => wait.rerun).length,
    forecast: forecast(greenPct),
    longest: {
      minutes: Math.round(longest.minutes),
      title: longest.runs[0].pr.title,
      url: longest.runs[0].pr.url,
      check: slowestCheck.name,
      checkMinutes: Math.round(runMinutes(slowestCheck)),
    },
    providers,
    copilotRuns: copilot.length,
    copilotHours: Math.round(sum(copilot.filter((run) => runMinutes(run) <= STUCK_RUN_MINUTES), runMinutes) / 60),
  };
}

/** @param {number} greenPct */
function forecast(greenPct) {
  if (greenPct >= 90) return { icon: '☀️', label: 'Sunny' };
  if (greenPct >= 75) return { icon: '🌤️', label: 'Mostly sunny' };
  if (greenPct >= 60) return { icon: '⛅', label: 'Partly cloudy' };
  if (greenPct >= 40) return { icon: '🌥️', label: 'Mostly cloudy' };
  return { icon: '⛈️', label: 'Thunderstorms' };
}

/** @param {any[]} prs */
function buildLanguages(prs) {
  const churn = new Map();
  for (const pr of prs) {
    for (const file of pr.files?.nodes ?? []) {
      if (GENERATED.test(file.path)) continue;
      const language = languageOf(file.path);
      churn.set(language, (churn.get(language) ?? 0) + file.additions + file.deletions);
    }
  }
  const total = [...churn.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return [];
  return top(churn, 5).map(([language, lines]) => ({ language, lines, pct: Math.round((lines / total) * 100) }));
}

/** @param {string} path */
function languageOf(path) {
  const base = path.split('/').pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'Docker';
  if (base === 'makefile' || base === 'magefile.go') return base === 'makefile' ? 'Make' : 'Go';
  const ext = base.includes('.') ? base.split('.').pop() ?? '' : '';
  return LANGUAGES[ext] ?? (ext ? `.${ext}` : 'Mystery files');
}

/**
 * @param {any[]} prs
 * @param {any[]} myReviews
 * @param {string} login
 */
function buildPeople(prs, myReviews, login) {
  /** @type {Map<string, { prs: Set<string>, bodies: string[], silent: number }>} */
  const reviewers = new Map();
  for (const pr of prs) {
    for (const review of pr.reviews.nodes) {
      const who = review.author?.login;
      if (!who || who === login) continue;
      const entry = reviewers.get(who) ?? { prs: new Set(), bodies: [], silent: 0 };
      entry.prs.add(pr.id);
      if (review.body.trim()) entry.bodies.push(review.body.trim());
      else if (review.state === 'APPROVED') entry.silent++;
      reviewers.set(who, entry);
    }
  }

  const reviewedAuthors = countBy(myReviews, (review) => review.pr.author?.login ?? 'ghost');
  const uniqueReviewedAuthors = new Map();
  for (const review of myReviews) {
    const who = review.pr.author?.login ?? 'ghost';
    uniqueReviewedAuthors.set(who, (uniqueReviewedAuthors.get(who) ?? new Set()).add(review.pr.id));
  }

  const humans = [...reviewers.entries()].filter(([who]) => !BOT.test(who)).sort((a, b) => b[1].prs.size - a[1].prs.size);
  const topReviewer = humans[0]
    ? {
        login: humans[0][0],
        prs: humans[0][1].prs.size,
        catchphrase: catchphrase(humans[0][1].bodies),
        silentApprovals: humans[0][1].silent,
        runnersUp: humans.slice(1, 4).map(([who, entry]) => ({ login: who, prs: entry.prs.size })),
      }
    : null;

  const duetScores = new Map();
  for (const [who, entry] of reviewers) duetScores.set(who, { theyReviewed: entry.prs.size, youReviewed: 0 });
  for (const [who, ids] of uniqueReviewedAuthors) {
    const entry = duetScores.get(who) ?? { theyReviewed: 0, youReviewed: 0 };
    entry.youReviewed = ids.size;
    duetScores.set(who, entry);
  }
  const duetRanked = [...duetScores.entries()]
    .filter(([who]) => who !== login && who !== 'ghost')
    .sort((a, b) => b[1].theyReviewed + b[1].youReviewed - (a[1].theyReviewed + a[1].youReviewed));
  const humanDuet = duetRanked.find(([who]) => !BOT.test(who));
  const botDuet = duetRanked.find(([who]) => BOT.test(who));
  const duet = humanDuet ? { login: humanDuet[0], ...humanDuet[1] } : null;
  const botFriend = botDuet ? { login: botDuet[0], prs: botDuet[1].theyReviewed + botDuet[1].youReviewed } : null;

  const favoriteToReview = top(reviewedAuthors, 1)[0];
  return {
    topReviewer,
    duet,
    botFriend,
    favoriteToReview: favoriteToReview ? { login: favoriteToReview[0], reviews: favoriteToReview[1] } : null,
    reviewerCount: reviewers.size,
  };
}

/** @param {string[]} bodies */
function catchphrase(bodies) {
  const short = bodies.filter((body) => body.length <= 140);
  const repeated = top(countBy(short, (body) => body.toLowerCase()), 1)[0];
  if (repeated && repeated[1] > 1) {
    const original = short.find((body) => body.toLowerCase() === repeated[0]);
    return { text: original, times: repeated[1] };
  }
  const shortest = short.sort((a, b) => a.length - b.length).find((body) => body.length >= 2);
  return shortest ? { text: shortest, times: 1 } : null;
}

/** @param {any[]} prs */
function buildAnthem(prs) {
  const files = new Map();
  for (const pr of prs) {
    for (const file of pr.files?.nodes ?? []) {
      if (GENERATED.test(file.path)) continue;
      const entry = files.get(file.path) ?? { prs: 0, churn: 0 };
      entry.prs++;
      entry.churn += file.additions + file.deletions;
      files.set(file.path, entry);
    }
  }
  const ranked = [...files.entries()].sort((a, b) => b[1].prs - a[1].prs || b[1].churn - a[1].churn);
  if (ranked.length === 0) return null;
  const [path, entry] = ranked[0];
  return {
    path,
    file: path.split('/').pop(),
    prs: entry.prs,
    churn: entry.churn,
    runnersUp: ranked.slice(1, 5).map(([p, e]) => ({ file: p.split('/').pop(), path: p, prs: e.prs })),
  };
}

/**
 * @param {Date[]} events
 * @param {any[]} commits
 */
function buildRhythm(events, commits) {
  const heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const at of events) heatmap[at.getDay()][at.getHours()]++;

  const hourTotals = new Array(24).fill(0);
  const dayTotals = new Array(7).fill(0);
  heatmap.forEach((row, day) => row.forEach((count, hour) => {
    hourTotals[hour] += count;
    dayTotals[day] += count;
  }));
  const peakHour = hourTotals.indexOf(Math.max(...hourTotals));
  const peakDay = dayTotals.indexOf(Math.max(...dayTotals));

  const days = countBy(events, (at) => localDay(at));
  const busiest = top(days, 1)[0];
  const sortedDays = [...days.keys()].sort();
  let streak = 0;
  let best = { length: 0, end: '' };
  for (let i = 0; i < sortedDays.length; i++) {
    const contiguous = i > 0 && dayDiff(sortedDays[i - 1], sortedDays[i]) === 1;
    streak = contiguous ? streak + 1 : 1;
    if (streak > best.length) best = { length: streak, end: sortedDays[i] };
  }

  const lateNight = commits
    .map((commit) => ({ commit, at: new Date(commit.authoredDate) }))
    .map(({ commit, at }) => ({ commit, at, score: (at.getHours() + 19) % 24 }))
    .filter(({ at }) => at.getHours() >= 21 || at.getHours() < 5)
    .sort((a, b) => b.score - a.score || b.at.getMinutes() - a.at.getMinutes())[0];

  const fridayAfter4 = commits.filter((commit) => {
    const at = new Date(commit.authoredDate);
    return at.getDay() === 5 && at.getHours() >= 16;
  }).length;
  const weekend = events.filter((at) => at.getDay() === 0 || at.getDay() === 6).length;

  return {
    heatmap,
    peakHour,
    peakHourLabel: hourLabel(peakHour),
    peakDay: DAY_NAMES[peakDay],
    activeDays: days.size,
    busiestDay: busiest ? { date: busiest[0], count: busiest[1] } : null,
    longestStreak: best,
    lateNight: lateNight
      ? {
          time: lateNight.at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
          date: lateNight.at.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
          message: firstLine(lateNight.commit.message),
          repo: lateNight.commit.repo,
        }
      : null,
    nightShare: events.length
      ? Math.round((events.filter((at) => at.getHours() >= 21 || at.getHours() < 5).length / events.length) * 100)
      : 0,
    weekendShare: events.length ? Math.round((weekend / events.length) * 100) : 0,
    fridayAfter4,
  };
}

/** @param {any[]} commits */
function buildWords(commits) {
  const lines = commits.map((commit) => firstLine(commit.message));
  const words = new Map();
  for (const line of lines) {
    const tokens = line
      .toLowerCase()
      .replace(/\[[^\]]*\]/g, ' ')
      .split(/[^a-z']+/)
      .filter((word) => word.length >= 3 && !STOPWORDS.has(word));
    for (const word of tokens) words.set(word, (words.get(word) ?? 0) + 1);
  }
  const has = (/** @type {RegExp} */ pattern) => lines.filter((line) => pattern.test(line)).length;
  const repeated = top(countBy(lines, (line) => line.toLowerCase().trim()), 1)[0];
  return {
    cloud: top(words, 28).map(([word, count]) => ({ word, count })),
    fix: has(/\bfix(es|ed)?\b/i),
    wip: has(/\bwip\b/i),
    typo: has(/\btypo/i),
    regret: has(/\b(oops|again|actually|really|finally|for real|maybe|please|ugh)\b/i),
    lint: has(/\blint/i),
    tests: has(/\btests?\b/i),
    shortest: lines.filter((line) => line.trim()).sort((a, b) => a.length - b.length)[0] ?? null,
    mostRepeated: repeated && repeated[1] > 1 ? { message: repeated[0], times: repeated[1] } : null,
  };
}

/**
 * @param {any[]} incidents
 * @param {Date[]} events
 * @param {any[]} runs
 */
function buildOutages(incidents, events, runs) {
  if (incidents.length === 0) return null;
  const windows = incidents.map((incident) => ({
    ...incident,
    start: Date.parse(incident.startedAt),
    end: Date.parse(incident.resolvedAt),
    hours: Math.max(0, (Date.parse(incident.resolvedAt) - Date.parse(incident.startedAt)) / 3_600_000),
  }));
  const times = events.map((at) => at.getTime()).sort((a, b) => a - b);
  const touched = (/** @type {{ start: number, end: number }} */ w) => {
    const i = lowerBound(times, w.start);
    return i < times.length && times[i] <= w.end;
  };
  const affected = windows.filter(touched);

  const componentHours = new Map();
  const componentCounts = new Map();
  for (const w of windows) {
    for (const component of w.components) {
      componentHours.set(component, (componentHours.get(component) ?? 0) + w.hours);
      componentCounts.set(component, (componentCounts.get(component) ?? 0) + 1);
    }
  }
  // Outside CI like Cloud Build hears about pushes through webhooks, so those incidents count too.
  const ciWindows = windows.filter((w) => w.components.includes('Actions') || w.components.includes('Webhooks'));
  const redDuringIncident = runs.filter((run) => {
    if (!RED.has(run.conclusion)) return false;
    const start = Date.parse(run.startedAt);
    const end = Date.parse(run.completedAt);
    return ciWindows.some((w) => start <= w.end && end >= w.start);
  }).length;

  const serious = windows.filter((w) => w.impact === 'major' || w.impact === 'critical');
  const pool = (affected.length ? affected : serious.length ? serious : windows);
  const worst = pool.reduce((a, b) => (impactRank(b.impact) * 100 + b.hours > impactRank(a.impact) * 100 + a.hours ? b : a));

  return {
    total: windows.length,
    affected: affected.length,
    critical: windows.filter((w) => w.impact === 'critical').length,
    major: windows.filter((w) => w.impact === 'major').length,
    totalHours: Math.round(sum(windows, (w) => w.hours)),
    actionsHours: Math.round(componentHours.get('Actions') ?? 0),
    redDuringIncident,
    byComponent: top(componentCounts, 6).map(([component, count]) => ({
      component,
      count,
      hours: Math.round(componentHours.get(component) ?? 0),
    })),
    worst: {
      name: worst.name,
      url: worst.url,
      impact: worst.impact,
      hours: Math.round(worst.hours * 10) / 10,
      date: new Date(worst.start).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }),
      youWereThere: touched(worst),
    },
  };
}

/** @param {string} impact */
function impactRank(impact) {
  return { critical: 3, major: 2, minor: 1 }[impact] ?? 0;
}

/** @param {any[]} prs */
function buildFavoriteBug(prs) {
  const bugs = prs.filter((pr) => BUG.test(pr.title) || BUG.test(pr.headRefName));
  if (bugs.length === 0) return null;
  const scored = bugs.map((pr) => {
    const days = daysOpen(pr);
    const changeRequests = pr.reviews.nodes.filter((review) => review.state === 'CHANGES_REQUESTED').length;
    const score =
      pr.commits.totalCount + pr.comments.totalCount + 2 * pr.reviewThreads.totalCount +
      2 * pr.forcePushes.filteredCount + 3 * changeRequests + days / 2;
    return { pr, days, changeRequests, score };
  });
  const best = scored.sort((a, b) => b.score - a.score)[0];
  return {
    count: bugs.length,
    title: best.pr.title,
    url: best.pr.url,
    repo: best.pr.repository.nameWithOwner,
    days: Math.round(best.days),
    commits: best.pr.commits.totalCount,
    threads: best.pr.reviewThreads.totalCount,
    reviews: best.pr.reviews.nodes.length,
    forcePushes: best.pr.forcePushes.filteredCount,
    changeRequests: best.changeRequests,
    merged: Boolean(best.pr.mergedAt),
  };
}

/**
 * Picks standout PRs from merged work only.
 * @param {any[]} merged
 */
function buildHits(merged) {
  if (merged.length === 0) return null;
  const pick = (/** @type {any} */ pr) => pr && {
    title: pr.title,
    url: pr.url,
    repo: pr.repository.nameWithOwner,
    lines: pr.additions + pr.deletions,
    days: Math.round(daysOpen(pr) * 10) / 10,
    minutes: pr.mergedAt ? Math.round((Date.parse(pr.mergedAt) - Date.parse(pr.createdAt)) / 60000) : null,
    talk: pr.comments.totalCount + pr.reviewThreads.totalCount,
  };
  const by = (/** @type {any[]} */ list, /** @type {(pr: any) => number} */ score) =>
    list.length ? list.reduce((a, b) => (score(b) > score(a) ? b : a)) : null;
  const sizes = merged.map((pr) => pr.additions + pr.deletions).sort((a, b) => a - b);
  return {
    biggest: pick(by(merged, (pr) => pr.additions + pr.deletions)),
    longest: pick(by(merged, daysOpen)),
    fastest: pick(by(merged, (pr) => -(Date.parse(pr.mergedAt) - Date.parse(pr.createdAt)))),
    chattiest: pick(by(merged, (pr) => pr.comments.totalCount + pr.reviewThreads.totalCount)),
    medianLines: sizes[Math.floor(sizes.length / 2)],
  };
}

/** @param {any} pr */
function daysOpen(pr) {
  const end = pr.mergedAt ?? pr.closedAt ?? new Date().toISOString();
  return (Date.parse(end) - Date.parse(pr.createdAt)) / 86_400_000;
}

/**
 * Picks the persona the year's habits point to most strongly.
 * @param {{ prs: any[], merged: any[], commits: any[], myReviews: any[], ci: any, totals: any, rhythm: any }} input
 */
function buildAura({ prs, merged, commits, myReviews, ci, totals, rhythm }) {
  const perPr = (/** @type {number} */ n) => (prs.length ? n / prs.length : 0);
  const auras = [
    {
      key: 'night',
      name: 'The Midnight Merger',
      blurb: 'Your best ideas arrive after dark. So do your commits.',
      colors: ['#1e1b4b', '#7c3aed'],
      score: rhythm.nightShare / 20,
      trait: `${rhythm.nightShare}% of your activity happened after 9 PM`,
    },
    {
      key: 'friday',
      name: 'The Friday Afternoon Shipper',
      blurb: 'Nothing says “have a great weekend” like a fresh commit at 4:45 PM.',
      colors: ['#831843', '#fb923c'],
      score: commits.length ? rhythm.fridayAfter4 / commits.length / 0.08 : 0,
      trait: `${rhythm.fridayAfter4} commits after 4 PM on a Friday`,
    },
    {
      key: 'force',
      name: 'The Force-Pusher',
      blurb: 'History is written by whoever ran git push --force last.',
      colors: ['#7f1d1d', '#f97316'],
      score: perPr(totals.forcePushes) / 1.5,
      trait: `${totals.forcePushes.toLocaleString()} force-pushes`,
    },
    {
      key: 'lgtm',
      name: 'The LGTM Speedrunner',
      blurb: 'Approved. No notes. Next.',
      colors: ['#064e3b', '#22c55e'],
      score: myReviews.length ? (totals.silentApprovals / myReviews.length) * Math.min(1, myReviews.length / 40) * 1.6 : 0,
      trait: `${totals.silentApprovals} approvals without a single word`,
    },
    {
      key: 'artisan',
      name: 'The Thousand-Line Artisan',
      blurb: 'Why ship ten small PRs when one magnificent one will do?',
      colors: ['#78350f', '#facc15'],
      score: merged.length ? median(merged.map((pr) => pr.additions + pr.deletions)) / 500 : 0,
      trait: `Your median PR touched ${median(merged.map((pr) => pr.additions + pr.deletions))} lines`,
    },
    {
      key: 'negative',
      name: 'The Net-Negative Hero',
      blurb: 'The best code is the code you deleted.',
      colors: ['#0c4a6e', '#38bdf8'],
      score: totals.deletions > totals.additions ? 1.3 + totals.deletions / Math.max(1, totals.additions) / 4 : 0,
      trait: `${(totals.deletions - totals.additions).toLocaleString()} net lines deleted`,
    },
    {
      key: 'flaky',
      name: 'The Flaky Test Whisperer',
      blurb: 'You know which tests fail on Tuesdays. You re-run them anyway.',
      colors: ['#4a044e', '#ec4899'],
      score: ci && ci.pushes ? (ci.reruns / ci.pushes) * 8 : 0,
      trait: ci ? `${ci.reruns} CI re-runs` : '',
    },
    {
      key: 'gatekeeper',
      name: 'The Gatekeeper',
      blurb: 'Nothing merges without passing through you first.',
      colors: ['#134e4a', '#2dd4bf'],
      score: prs.length ? totals.prsReviewed / prs.length / 1.5 : totals.prsReviewed > 0 ? 2 : 0,
      trait: `${totals.prsReviewed} teammates' PRs reviewed`,
    },
    {
      key: 'steady',
      name: 'The Steady Shipper',
      blurb: 'Small PRs. Green builds. Daylight hours. Suspiciously well-adjusted.',
      colors: ['#1e3a8a', '#6366f1'],
      score: 0.9,
      trait: `${totals.prsMerged} PRs merged`,
    },
  ];
  const ranked = auras.sort((a, b) => b.score - a.score);
  const [winner] = ranked;
  return {
    key: winner.key,
    name: winner.name,
    blurb: winner.blurb,
    colors: winner.colors,
    traits: ranked.filter((aura) => aura.trait && aura.score >= 0.3).slice(0, 3).map((aura) => aura.trait),
  };
}

// Small helpers.

/**
 * Groups items by key. Map.groupBy needs Node 21, and the extension supports Node 20.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} key
 * @returns {Map<string, T[]>}
 */
function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
}

/**
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} key
 */
function countBy(items, key) {
  const counts = new Map();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

/**
 * @param {Map<string, number>} counts
 * @param {number} n
 * @returns {[string, number][]}
 */
function top(counts, n) {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

/**
 * @template T
 * @param {T[]} items
 * @param {(item: T) => number} fn
 */
function sum(items, fn) {
  return items.reduce((total, item) => total + fn(item), 0);
}

/** @param {number[]} values */
function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** @param {string} message */
function firstLine(message) {
  return message.split('\n')[0].trim();
}

/** @param {Date} at */
function localDay(at) {
  return at.toLocaleDateString('en-CA');
}

/**
 * @param {string} a
 * @param {string} b
 */
function dayDiff(a, b) {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

/** @param {number} hour */
function hourLabel(hour) {
  if (hour === 0) return '12 AM';
  if (hour === 12) return '12 PM';
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

/**
 * @param {number[]} sorted
 * @param {number} value
 */
function lowerBound(sorted, value) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
