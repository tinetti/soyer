# Implementation Spec: Soyer Home - Phase 3: GitLab

**Contract**: ./contract.md
**Estimated Effort**: M

## Technical Approach

Soyer touches GitHub in three places: looking up the PR of a branch (`findPr`), the default check of a `/soyer:cook` leg (`prCheck`), and the check for `gh` at a takeover (`checkPrereqs`). Each repo in the plan already has a `host`. This phase gives each of the three a GitLab form, chosen by that field.

GitLab is read through `glab api`, which returns GitLab's REST answer unchanged. That answer is [documented field by field](https://docs.gitlab.com/api/merge_requests/), while the docs of `glab mr list` don't say which JSON fields it prints. It matters because no real GitLab is used to check this work.

A merge request becomes a `PullRequest` as soon as it is read, so status, the board, phases and `finish` need no change. Two functions with an `if` on the host are enough. Do not add a provider interface.

Start from `main` with phase 2 merged.

## Decisions Considered and Rejected

_Carried from the contract; consult before making gap decisions._

- **Read GitLab through `glab api` and its documented REST fields** — rejected: `glab mr list --output json`. Its docs don't say which JSON fields it prints, and no real GitLab is used to check the stand-in.
- **A repo's host type is stored in the plan**, worked out from origin if the host name contains `github` or `gitlab`, and given by the user otherwise — rejected: asking gh and glab which hosts they are logged in to. The exit codes for unknown hosts are not documented.
- **GitLab is proven with a stand-in `glab` only** — rejected: a trial at work before release, or a scratch project on gitlab.com. The user's choice; a difference from the real `glab` would show up at work.
- **Out of scope**: hosts other than GitHub and GitLab.

## Feedback Strategy

**Inner-loop command**: `bun test tests/gitlab.test.ts`

**Playground**: the test suite, with a stand-in `glab` next to the one for `gh`.

**Why this approach**: the stand-in is the agreed proof, and it runs in seconds.

## File Changes

### New Files

| File Path              | Purpose                                              |
| ---------------------- | ---------------------------------------------------- |
| `src/gitlab.ts`        | The merge request of a branch, and GitLab's check    |
| `src/pulls.ts`         | `findPr` and `prCheck` by the repo's host            |
| `tests/gitlab.test.ts` | GitLab repos, and efforts over both hosts            |

### Modified Files

| File Path                  | Changes                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `src/github.ts`            | Keeps GitHub's form of both functions and the shared types                                    |
| `src/state.ts`             | `findPr` from `pulls.ts`; the warning names the host that could not be reached                |
| `src/progress.ts`          | `findPr` and `prCheck` from `pulls.ts`; the same wording                                      |
| `src/cook.ts`              | `findPr` and `prCheck` from `pulls.ts`; wording                                               |
| `src/launch.ts`            | `prCheck` from `pulls.ts`; "merge request" in the brief                                       |
| `src/repos.ts`             | Remove the reason `GitLab is not supported yet`, wherever phase 1 put it                      |
| `src/prereqs.ts`           | Checks `gh` or `glab` by the hosts in the plan                                                |
| `src/orchestrator.ts`      | Checks them once the plan is known                                                            |
| `src/render.ts`            | `!12` instead of `#12` for GitLab, if it prints PR numbers itself                             |
| `src/render-board.ts`      | The same                                                                                      |
| `README.md`                | GitLab, `glab auth login`, giving the host of a self-hosted server                            |
| `tests/helpers/fixture.ts` | The stand-in `glab`, and setting a branch's merge request                                     |

## Implementation Details

### 1. Looking up a merge request

**Pattern to follow**: `findPr` in `src/github.ts`.

```typescript
/** src/gitlab.ts */
export function findMergeRequest(root: string, branch: string, signal?: AbortSignal): Promise<PrLookup>;
export const mergeRequestCheck = (branch: string): string => /* below */;

/** src/pulls.ts */
export const findPr = (repo: Repo, branch: string, signal?: AbortSignal): Promise<PrLookup>;
export const prCheck = (repo: Repo, branch: string): string;
```

Run in the repo's folder, because `glab` takes the host and the project from its remote:

```bash
glab api "projects/:fullpath/merge_requests?source_branch=<encoded branch>&state=all&order_by=created_at&sort=desc&per_page=1"
```

`glab` replaces `:fullpath` with the current project. Encode the branch with `encodeURIComponent`, because it usually has a slash.

| GitLab        | `PullRequest`                                                            |
| ------------- | ------------------------------------------------------------------------ |
| `iid`         | `number`. Not `id`, which is unique over all of GitLab                   |
| `web_url`     | `url`                                                                    |
| `opened`      | `OPEN`                                                                   |
| `locked`      | `OPEN`: GitLab uses it briefly while it merges                           |
| `merged`      | `MERGED`                                                                 |
| `closed`      | `CLOSED`                                                                 |

An empty list is `none`. A timeout, an exit code other than 0, or an answer of another shape is `unknown`, with a reason, as for `gh`. An error can come as a JSON object such as `{"message": "401 Unauthorized"}` instead of a list; use that message as the reason.

**Feedback loop**:

- **Playground**: `tests/gitlab.test.ts` with the stand-in.
- **Experiment**: each state; an empty list; an error object; no JSON; exit code 1; `glab` not installed; a hang with a signal; the branches `feat/a&b` and `feat/ü`.
- **Check command**: `bun test tests/gitlab.test.ts`

### 2. The check of a `/soyer:cook` leg

```typescript
export const mergeRequestCheck = (branch: string): string =>
  `glab api ${quote(path(branch))} | grep -Eq '"state": *"(opened|locked|merged)"'`;
```

Use the same `path(branch)` as the lookup. Other objects in the answer also have a `state`, such as the author's `active`, but none of these three values occurs there, except that a milestone can be `closed`, which the pattern leaves out on purpose.

`launch.ts` and `progress.ts` compare a leg's check with `prCheck(...)`. They must pass the repo of that leg, or a GitLab leg is never recognized and its cook is not told to open a merge request.

### 3. Missing tools

`checkPrereqs` runs before the plan is known, and now keeps only tmux, git and claude. Add `checkHosts(hosts)`, which `takeOver` calls with the hosts in the plan, and which returns only warnings:

| Hosts in the plan | Tools checked                                 |
| ----------------- | --------------------------------------------- |
| None yet          | None                                          |
| GitHub            | `gh`, `gh auth status`, as today              |
| GitLab            | `glab`, `glab auth status` in the repo's folder |
| Both              | Both                                          |

Run `glab auth status` in each GitLab repo's folder, so that it looks at that repo's server. Its exit code without a login is not documented. Treat anything but 0 as a warning and nothing more, so that a wrong guess can't stop Soyer.

### 4. Wording

"PR" stays the word for both in code, status and the board. Only three places name the host:

- The warning that a host can't be reached: `GitLab could not be reached (...)`.
- The cook's brief: `open a merge request from this branch`.
- The number: `!7` for GitLab.

### 5. The stand-in `glab`

**Pattern to follow**: `GH_STUB` in `tests/helpers/fixture.ts`, with the same files for slow, failing and hanging calls.

It accepts only `auth status` and `api projects/:fullpath/merge_requests?...`, and fails on anything else, so that a call to another command shows up. It must check that `state=all` is there. Build its answers from a full example in GitLab's documentation, nested `author` and `milestone` included, not only from the fields that Soyer reads.

## Testing Requirements

| Test File              | Coverage                                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/gitlab.test.ts` | For each of opened, merged, closed, none and unreachable: the same phase and next step as the GitHub counterpart, run through one shared table |
| `tests/gitlab.test.ts` | A `/soyer:cook` leg's check with each state; its brief asks for a merge request                                                           |
| `tests/gitlab.test.ts` | An effort over a GitHub and a GitLab repo: one merged, then both                                                                         |
| `tests/gitlab.test.ts` | Origins: `https://gitlab.example.com/...`, `git@gitlab.com:...`, `git@github-work:...`, `https://code.example.com/...` without and with a host |
| `tests/gitlab.test.ts` | A plan with only GitLab repos gives no warning about `gh`                                                                                |

### Manual Testing

None before the release, by the user's choice. Put these in the PR description for the first use at work:

- [ ] In a work repo: `glab api "projects/:fullpath/merge_requests?state=all&per_page=1"` prints a list whose entry has `iid`, `state` and `web_url`.
- [ ] `/soyer:status` shows the merge request of a running effort.

## Failure Modes

| Component  | Failure Mode              | Trigger                                                       | Impact                                       | Mitigation                                                          |
| ---------- | ------------------------- | ------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| Lookup     | The stand-in was wrong    | The real `glab` differs                                       | PRs are unknown, so nothing counts as merged | Accepted by the user. The reason in the warning shows what it printed |
| Lookup     | Wrong project             | origin is a fork, or the repo has several remotes             | Another project's merge requests, or none    | `glab` chooses, as `gh` does. Say in the README how to set its default |
| Lookup     | Wrong server              | `GITLAB_HOST` is set in the environment                       | Possibly the wrong server; the order is undocumented | Not handled. Mention it in the README                        |
| Check      | No login inside a cook    | `glab` is logged in with a variable that the tmux server lacks | The leg never passes                         | The check's last output is in the news, as for `gh`                 |
| Host       | Guessed wrong             | A GitHub server with `gitlab` in its name, or the reverse     | PRs are unknown                              | `apply` with the right `host` for that repo                         |

## Validation Commands

```bash
bun test tests/gitlab.test.ts
bun run check
grep -rn 'from "./github.ts"' src   # types, and pulls.ts
```

## Rollout Considerations

- One PR, titled `feat: track GitLab merge requests`.
- State in the PR description that it was never run against a real GitLab, and include the two manual checks above.
- **Rollback plan**: install the previous version. GitLab repos then show their PRs as unknown.
