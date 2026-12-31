# Naming research: a tmux orchestrator for Claude Code

You are a fresh session with no prior context. This file is your brief.
Your one job is to research and recommend names. Do not design or build the product.

## What the user asked for (verbatim)

> I want the orchestrator in this flow to be special, ideally named. the product
> could be named after that person, or the product name might have a designated
> leader like this.

So there are two valid patterns. Explore both:

- **A. Product named after the leader.** One name does both jobs.
- **B. Product name that implies a leader.** The product is a place, crew, vessel or
  institution, and the orchestrator has its own title or name within it.

"Person" may mean a role/title, a historical or mythological figure, or an invented
character. Cover all three.

## The product

A new, standalone Claude Code plugin.

- One tmux session per project. You start in one Claude session and work out what to build.
- That same session is then promoted to **orchestrator**. It writes a contract file and
  launches and tracks the other sessions.
- **Window = effort** (a branch with its own worktree). **Pane = leg** (one fresh `claude`
  session doing one step), plus helper panes such as a dev server.
- Default mode proposes the next launch and waits for a yes. Auto mode moves from leg to leg
  alone, but stops for merging a PR, deleting a worktree and starting a new effort.
- The orchestrator directs, watches and remembers the plan. Workers do the work, and the user
  can jump into any of them. The user stays in charge of the orchestrator.

## Where the name appears

- Plugin and slash commands: `/<name>:status`
- Dot-directory in users' repos: `.<name>/contract.json`
- Repo name, and probably a CLI command
- The orchestrator's tmux window name, and how it may refer to itself

## Context

- The author's related plugin is `waybill` (freight theme: waybill, docket, bay, leg, fleet).
  The new product does not depend on it. A matching theme is a bonus, not a requirement.
- Another of the author's plugins is named `tmux`, so avoid names that would blur with it.

## Already suggested, none chosen yet

yardmaster, dispatch, switchyard, trainmaster, signalbox, roundhouse, turntable, railhead,
stevedore, dockmaster, gantry, wheelhouse, marshal.

These were suggested before the "special, named leader" request. You may revive one if it
fits, for example as pattern B with a named leader, but bring mostly new ideas.

## What makes a good name

- Short, easy to spell, say and type; ideally 10 letters or fewer
- The leader feels like a distinct character, not a generic job title
- Suggests directing others, not doing the work
- Reads well in `/<name>:status` and `.<name>/`
- No unfortunate meanings, and not another company's product or trademarked character

## How to work

1. Brainstorm widely, then cut to about 10 candidates across both patterns.
2. Check each for collisions with web searches, plus npm, Homebrew and GitHub. Look hardest at
   developer tools, tmux tools, and AI or agent orchestrators. Report what you found and where,
   and mark anything you could not check as unchecked. Never claim a name is "available" beyond
   what you checked.
3. Keep searches generic. Do not put the user's name, email, project names or local paths in them.
4. Write the result to `/tmp/orchestrator-naming/RESULTS.md`:
   - your top pick and why, in two or three sentences
   - a table: product name, orchestrator's name, pattern (A/B), why it fits, collisions found
   - names you rejected because of collisions, one line each
5. Show the user the top 3 in this pane and discuss them. The user makes the choice.

## Limits

- Write only inside `/tmp/orchestrator-naming/`. Do not change anything in the repository you
  were started in, and do not create branches, worktrees, commits or PRs.
- Do not register, reserve or publish any name.
