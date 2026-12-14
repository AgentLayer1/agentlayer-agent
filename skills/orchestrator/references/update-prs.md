# Update PRs: bring the operator's pull requests up to date with their base

"Update my PRs with main": merge each PR's base into its branch on GitHub, as its Update branch button does. Local
checkouts are never touched. Every update goes through `github_pr_update_branch`, which asks the operator each time and updates only a pull request they opened.

## 1. Gather

- **Which repositories:** each repository a roster row's folder is in (`git -C <folder> remote get-url origin`), plus
  any the operator names.
- **Which PRs:** `github_pr_list` per repository with `author: "@me"`, `state: open`, `limit: 100`. A PR is named
  `owner/repo#number`: two sessions on one PR are one update, and a PR with no session open on it counts too.
- **Left out:** a fork's branch (`isCrossRepository`), a draft unless the operator asks, and any PR on a repository
  whose list didn't load (say which).

## 2. Preview

For each PR, `github_pr_view` with `behind_by: true`, and say plainly:

| PR | Base ← head | Behind | Conflicts | Sessions on it |
| --- | --- | --- | --- | --- |
| acme/app#42 | main ← ada/export (`a1b2c3d`) | 3 commits | none | Invoice export |

- **Behind** is the view's `behindBy`, the base's commits the head lacks. `null` means that read failed: say unknown,
  never guess.
- Offer only the PRs confirmed behind and not conflicting. List the rest under the table, one reason each.
- A read that failed leaves that PR out, named.

## 3. One pick, then one call per PR

Ask once which to update (AskUserQuestion, multi-select, with "none"). For each picked PR, call
`github_pr_update_branch` with its `repo`, `number` and the `expected_head_sha` the preview showed (`headRefOid`). The
host asks before each call. Report every result, whatever another's was:

- **updated:** the base is in;
- **pending:** GitHub accepted it and is still merging; look at the PR in a minute (no retry loop);
- **refused:** its line says why (the head moved, a conflict, already up to date, or GitHub's own answer).

## 4. Afterwards

For each updated PR with a session on it, the local branch is now behind its remote: show
`git -C <folder> pull --ff-only` for the operator. It goes to those sessions only through an approved Tell
([tell](tell.md)).
