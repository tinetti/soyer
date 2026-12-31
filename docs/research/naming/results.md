# Naming results: a tmux orchestrator for Claude Code

Checked 2026-12-30.

## Top pick: Quince

Peter Quince, in *A Midsummer Night's Dream*, casts the play, hands each worker a part, sets the
rehearsal and keeps an unruly crew on script: a director, and a distinct character. The name is six
letters, easy to say and type, and I found no agent orchestrator, tmux tool or Claude plugin using it.
The main cost is that Quince is also a large online retailer with registered trademarks, so web
search for the bare word will be crowded.

## Candidates

| # | Product | Orchestrator | Pattern | Why it fits | Collisions found |
|---|---|---|---|---|---|
| 1 | **quince** | Quince (Peter Quince) | A | Casts and directs other workers. `/quince:status`, `.quince/` | Retailer Quince (Last Brand, Inc.) holds QUINCE marks for retail and housewares. npm taken (Redux middleware, last modified 2022). PyPI taken. GitHub: small unrelated repos, top 31 stars. |
| 2 | **fezziwig** | Fezziwig (Dickens) | A | The well-loved boss in *A Christmas Carol*; warm and memorable | GitHub: guardian/fezziwig, a Scala library, 10 stars. npm, PyPI, crates.io: no package. Harder to spell. |
| 3 | **argosy** | Ottoline (invented captain) | B | An argosy is a fleet of merchant ships, so it suits freight; each effort is a ship | crates.io `argosy`: "knowledge books for coding harnesses", updated Dec 2026, 514 downloads; an adjacent field. npm taken (microservice framework). GitHub: argosy-launcher, 834 stars, Android games; a 0-star multi-agent finance app. |
| 4 | **ottoline** | Ottoline | A | Distinct, human, no job title | GitHub: a 0-star AI agent for company accounts. npm, PyPI, crates.io: no package. From memory, unchecked: also a children's book series by Chris Riddell. |
| 5 | **armarius** | The Armarius | A | Head of a monastery scriptorium, who gave scribes their work | npm taken and active (aternosorg ZIP library); a separate Armarius site builder on npm. Obscure word. |
| 6 | **trireme** | The Trierarch (its captain) | B | One commander, many rowers | npm taken; PyPI taken (Cassandra migrations); apigee/trireme, 486 stars; trireme-lib, archived. No agent tool found. |
| 7 | **fugleman** | The Fugleman | A | The soldier a drill company follows | GitHub: three repos, 1 star at most. npm, PyPI, crates.io: no package. A fugleman demonstrates more than directs. |
| 8 | **wagonmaster** | The Wagonmaster | A | Leads a wagon train; freight-adjacent | One 0-star GitHub repo. npm, PyPI, crates.io: no package. A job title, and 11 letters. |
| 9 | **caravanserai** | Unnamed keeper | B | Inn where caravans stop | Small GitHub repos. No npm package. PyPI, crates.io and web unchecked. Long, hard to spell. |
| 10 | **fogg** | Fogg (Phileas Fogg) | A | Runs a journey to a strict schedule | chanzuckerberg/fogg, an active infrastructure-as-code tool, 305 stars. npm and PyPI taken. He travels rather than directs. |

No Homebrew formula or cask has any of these exact names.

## Rejected because of collisions

- **tiphys** (helmsman of the Argo): `@tiphys/kernel` on npm is a "fleet orchestration toolbelt" from a repo named tiphys-ai-helmsman
- **bosun**: yetidevworks/bosun is a tmux-native agent orchestrator; several others too
- **reeve**: reevesagents (417 stars) runs AI agents from other agents; other "reeve" agent orchestrators exist
- **coxswain**: at least three orchestrators for Claude or coding agents
- **troupe**: two agent-team tools, 439 and 148 stars
- **signalbox**: agent session switcher and Claude Code orchestrators
- **drover**: several coding-agent orchestrators
- **bellwether**: a Pi package that manages agents and panes, 94 stars; an npm PR-driving tool
- **seneschal**: a Claude-based workflow orchestrator and a Claude Code plugin
- **prospero**: a coding harness (363 stars), a Claude Code plugin, an agent control plane
- **ringmaster**: several Claude Code and agent orchestrators
- **castellan**: a coding agent, and an active npm rollout CLI
- **gaffer**: an AI coding factory, a Claude Code plugin, and two established projects
- **priory**: maxence-lefebvre/priory, "build your own agent factory"
- **roundhouse**: a Claude Code specialist team and a Claude Code chat hub
- **dragoman**: a multi-runtime orchestrator for Claude Code and Codex
- **vizier**: Google Vizier, and an npm timeline visualizer for Claude Code sessions
- **corypheus**: from memory, the name of a Dragon Age villain (a GitHub result also points there)

Rejected for meaning, not collisions: **palinurus**, the helmsman who falls asleep and goes overboard.

## What was and was not checked

- Checked for every candidate: exact name on npm, Homebrew formulae and casks; GitHub repository
  search on the name alone and with "claude" (most also with "tmux" and "agent").
- Checked for 1-8 and 10: PyPI and crates.io exact names, npm text search, and one or more web searches.
- Claude plugin manifests on GitHub were searched for quince, fezziwig, argosy, armarius and trireme:
  no hits.
- The web searches mostly returned generic results, so they are weak evidence that a name is unused.
- Unchecked: trademark registers (beyond a web search for Quince), domains, npm organization names,
  the Claude plugin marketplaces themselves, and meanings in other languages.
- "No package" means the registry returned not found. It does not mean the name can be registered.

---

# Round 2: freight and transport names

The user set aside the first ten and asked for names from the same world as waybill.
**Top pick: wharfinger.** A real freight role, the keeper of a wharf, but odd enough to sound like a character.

Checked for each: exact name on npm, PyPI, crates.io and Homebrew; GitHub repositories by name, with
"agent" and with "claude". Not checked: web search, trademarks, domains, plugin marketplaces.

| Name | Role | Collisions found |
|---|---|---|
| wharfinger | Keeps the wharf | No packages. Five GitHub repos, 1 star at most; one is a localhost port tool |
| supercargo | Owner's agent aboard, in charge of the cargo | PyPI and crates.io taken (the crate builds Docker images). Small GitHub repos, incl. go-steer/supercargo, a signed agent protocol, 0 stars |
| berthmaster | Assigns ships to berths | None found |
| hatchboss | Longshore foreman for one hatch | None found |
| walkingboss | Longshore supervisor over the hatch bosses | One 0-star repo |
| trainmaster | Supervises train crews on a rail division | No packages. Model railway and school projects on GitHub |
| freightmaster | Invented title | No packages. Eight tiny GitHub repos |
| lighterman | Moves cargo between ship and shore by barge | None found; does the work rather than directing it |

Rejected because of collisions: **harbormaster** (a crate coordinating AI agent swarms, an agent task
board), **yardmaster** (coding-agent mission control, 125 stars, and an agent supervisor crate),
**quaymaster** (clearance control for AI agents), **hostler** (agent resource coordinator, Claude Code
plugin), **trailboss** (several agent-herd tools), **loadmaster** (agent job queue), **purser** (Claude
Code orchestrator plugin), **teamster** (Claude Code plugin; also a labor union), **towerman** (coding
agent radar), **portmaster** (14,585-star firewall), **stevedore** and **dockmaster** (established tools).

---

# Decision: Soyer

Chosen by the user on 2026-12-30, after rounds on freight names and on kitchen, film and music themes.
Pattern A: the product and the orchestrator are both named Soyer (say "swah-YAY").

Alexis Soyer (died 1858) was head chef of London's Reform Club, set up a famine soup kitchen in
Dublin, improved army cooking in the Crimean War, and invented a field stove.

- Uses: `/soyer:status`, `.soyer/contract.json`, tmux window `soyer`
- Suggested vocabulary, not yet agreed: effort = station, leg = ticket, merge approval = the pass

Collisions found:
- **US trademark application, serial 50001552, SOYER, class 42**: software for analyzing hospitality and
  food-and-beverage data, plus AI software design. Pending, not registered, as of July 2026.
  https://trademarks.justia.com/500/01/soyer-50001552.html
- npm `soyer` is taken by a template library last published in 2015.
- The GitHub username `soyer` is taken (no public repos).
- Small unrelated GitHub repos. No agent, tmux or Claude tool found by this name.
- No package on PyPI, crates.io or Homebrew. No match in a GitHub search of Claude plugin manifests.

Unchecked: trademark offices directly, domains, plugin marketplaces, meanings in other languages.

Kitchen names rejected: **brigade** (itboy79/brigade, multi-agent orchestration with git worktrees and
an Escoffier tagline; BrigadeStack) and **escoffier** (escoffier-labs, the group behind BrigadeStack).
