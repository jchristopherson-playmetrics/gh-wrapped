# gh wrapped

Your year on GitHub, Spotify Wrapped-style. It covers your PRs, your top reviewer, your CI wait time and the GitHub outages you survived.

## Get yours

```bash
gh extension install jchristopherson-playmetrics/gh-wrapped && gh wrapped
```

It needs the [GitHub CLI](https://cli.github.com) signed in and Node.js 20 or newer. There's nothing else to install.

The first run takes a few minutes because GitHub search is rate-limited. Later runs read from a cache and finish in seconds. The page opens in your browser when it's ready.

## Options

```bash
gh wrapped --year 2025      # wrap another year
gh wrapped --refresh        # ignore the cache and fetch again
gh wrapped --no-open        # write the file without opening it
gh wrapped --out ~/Desktop/wrapped.html
gh wrapped --user someone   # wrap a teammate's activity you can see
```

Tap the right side of the page to go forward and the left side to go back. Hold to pause. The arrow keys work too. The last slide has a share card you can save as a PNG.

## What's in it

| Slide | Where the data comes from |
| --- | --- |
| PRs, commits and reviews | GitHub search, then GraphQL for each PR |
| Minutes waiting on CI | Check runs on your PR pushes from every CI provider, such as Actions and Google Cloud Build |
| Top genre | Lines changed per file extension in your PRs |
| Top reviewer and catchphrase | Reviews on your PRs |
| Top duet | Reviews in both directions between you and one person |
| Anthem | The file that shows up in the most of your PRs |
| Peak hours and late-night commit | Times of your commits, PRs and reviews in your local time zone |
| Commit word cloud | First lines of your commit messages |
| CI weather report | Green and red check runs and re-runs |
| Outages survived | githubstatus.com incidents that overlapped your own activity |
| Favorite bug | The bug-fix PR with the most commits, threads and force-pushes |
| Developer aura | A persona picked from the habits above |

## Privacy

Everything runs on your machine with your own `gh` token. The page is a local HTML file. Nothing is uploaded anywhere. The raw data is cached in `~/.cache/gh-wrapped/`. Delete that folder to clear it.

## Updating

```bash
gh extension upgrade wrapped
```
