# GitHub Activities

Both layouts use the same snapshot. The date at the top is the UTC collection date; the current day can still change. Only aggregates and calendar dates are published, never private repository names.

| Metric | What it counts |
| --- | --- |
| Joined / followed by | The account creation date, shown in completed years, and the current follower count. |
| Authored commits | Commits matched by GitHub's authenticated `author:USERNAME` search through the snapshot date, including accessible private repositories. GitHub searches indexed default branches, not every branch or local checkout. |
| Pull requests opened / reviewed | All authored pull requests, and distinct pull requests matching GitHub's `is:pr reviewed-by:USERNAME` search. Reviewing the same PR twice still counts once. |
| Issues opened / issue comments | Authored issues and GitHub's `user.issueComments` count. This includes conversation comments on issues and pull requests, not inline review comments. |
| Repositories / stargazers / forks / watchers | All owned repositories visible to the owner credential, including forks and archived repositories. Stars, forks and watcher **subscriptions** are summed per repository, not deduplicated across the account. |
| Space used / public packages | The sum of owned repositories' reported disk usage, converted from KiB to MiB or GiB, not account billing or package storage. Packages is the total in the [public package catalog](https://github.com/timbornemann?tab=packages), across registries, not the number of image tags. |
| Contribution calendar | The last 182 UTC dates, including today. Each tile is one day; colour follows GitHub's contribution level and height scales logarithmically with that day's count. It includes all activity GitHub puts in the calendar, not just commits. |
| Commit streaks | Consecutive UTC author dates from the same public and private commits used in the headline. A private-only day extends a streak; a review or issue alone does not. The longest streak covers the full indexed history. If today has no commits yet, yesterday's streak remains current until the day ends. |
| Commits per day | The highest daily count and the average for those authored commits in the last 182 UTC dates. The average includes zero-commit days. |

The calendar and the commit counter answer different questions. The green tiles show GitHub's profile contributions, including anonymized private activity when GitHub includes it. The headline, streaks and daily average use [commit search](https://docs.github.com/en/search-github/searching-on-github/searching-commits) instead. Restricted calendar contributions are never added to or guessed to be commits. See GitHub's [contribution rules](https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference), [contribution API](https://docs.github.com/en/graphql/reference/users#contributionscollection) and [watching versus starring](https://docs.github.com/en/rest/activity/watching#watching-versus-starring).

## Updating

The [metrics workflow](../.github/workflows/metrics.yml) runs daily at 00:00 UTC, on generator changes on the main branch, or manually via **Actions > GitHub profile metrics > Run workflow**. Its owner credential, `METRICS_TOKEN`, must be able to read the private repositories to be counted. For a fine-grained token, include the intended private repositories in its repository selection. The workflow's separate built-in token writes only the two SVGs; it is not the credential used to gather private activity.

The generator reads UTC author dates from the current default-branch tips of owned repositories and uses the commit index for contributions to other owners' repositories. It checks the combined breakdown against both the overall and the private-only search totals. If the histories are unavailable or disagree with the index, it uses the index for all dates. Large or incomplete searches are split into smaller time windows, so GitHub's 1,000-result cap does not drop older commits. With unverified private access or unreconciled data it publishes neither graphic. No commit messages, author emails, repository names or hashes are written to the SVGs or logs.

To reproduce locally with Node.js 24 or newer, sign in as the profile owner with `gh auth login`, or supply `METRICS_TOKEN` in the environment. No npm dependencies are required:

```sh
node --test scripts/metrics/metrics.test.mjs
node scripts/update-metrics.mjs
```
