# `/soyer:config auto-close-finished on`

**Why:** once an effort's PR is merged, approving every `finish` is a click that decides nothing.

**What:** `/soyer:config` shows the settings, and `/soyer:config <setting> on|off` changes one. The first setting is `auto-close-finished`, off by default. It holds in all of the user's projects and is stored in `~/.config/soyer/settings.json`.

With it on, Soyer runs `finish` on a merged effort without proposing it first, and the guard does not ask, if all of this is true:

- GitHub says that the effort's newest PR is merged, and its head commit is the commit that the worktree has checked out. The merge commit would be wrong for a squash merge.
- The worktree is on the effort's branch, without uncommitted changes or untracked files.
- `finish` is the only command in its Bash call. A `cd` before it could lead to another project than the one that was checked.

Otherwise the guard asks as before, and says why. Git-ignored files are deleted without a question, so the command and the README say so.

**Not changed:** merges, takeovers and other ways to delete a worktree still ask. `finish` still refuses while a cook is busy.

**Who can turn it on:** the user, by typing the command. The guard asks when a session runs it through the shell. Like the rest of the guard, this is not a security boundary.

## Approaches

1. **A setting of Soyer's own (picked):** can check the PR and the commit.
2. Never ask for a merged PR: simpler, but changes the default for everybody.
3. Claude Code's "don't ask again": cannot check the PR, and the rule names the version's folder, so it ends with each update.

Claude Code's box cannot get a third button, because a hook that asks only gets Yes and No.
