import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findPr, isPrCheck, prCheck } from "../src/github.ts";
import { prepareWorktree } from "../src/launch.ts";
import { readProgress, refreshProgress } from "../src/progress.ts";
import { deriveState } from "../src/state.ts";
import { choice, efforts, project, start } from "./helpers/cook.ts";
import { closeAll, createFixture, effort, type Fixture, TEST_TIMEOUT } from "./helpers/fixture.ts";

setDefaultTimeout(TEST_TIMEOUT);
afterEach(closeAll);

const HOST = "gitlab.example.test";
const LOGIN = `glab auth login --hostname ${HOST}`;

function on(remote: string, name = "origin"): Fixture {
  const fx = createFixture();
  fx.writeContract({ efforts: [effort("feat/a")] });
  fx.git(["remote", "add", name, remote]);
  return fx;
}
const onGitLab = () => on(`git@${HOST}:team/app.git`);
const askedGh = (fx: Fixture) => existsSync(join(fx.root, "stub", "gh-calls"));

describe("a project is on GitLab if", () => {
  test.each([
    `git@${HOST}:team/sub/app.git`,
    `ssh://git@${HOST}:2222/team/app.git`,
    `https://${HOST}/team/app.git`,
    `https://user:secret@${HOST}/team/app`,
  ])("its host is called gitlab: %s", async (remote) => {
    const fx = on(remote);
    fx.setMr("feat/a", "opened");
    expect(await findPr(fx.repo, "feat/a")).toMatchObject({ pr: { number: 7, state: "OPEN" } });
    expect(fx.glabCalls().join()).toContain(`GITLAB_HOST=${HOST} mr list`);
    expect(fx.glabCalls().join()).not.toContain("secret");
    expect(askedGh(fx)).toBe(false);
  });

  test("its host is called gitlab, and glab is told a port of its web address", async () => {
    const fx = on(`https://${HOST}:8443/team/app`);
    await findPr(fx.repo, "feat/a");
    expect(fx.glabCalls().join()).toContain(`GITLAB_HOST=${HOST}:8443 mr list`);
  });

  test("glab knows its host, whatever the name", async () => {
    const fx = on("git@code.example.test:team/app.git");
    fx.glabKnows("code.example.test");
    fx.setMr("feat/a", "merged");
    expect(await findPr(fx.repo, "feat/a")).toMatchObject({ pr: { state: "MERGED" } });
    expect(askedGh(fx)).toBe(false);
  });

  test("its only remote is, under another name", async () => {
    const fx = on(`git@${HOST}:team/app.git`, "upstream");
    fx.setMr("feat/a", "opened");
    expect(await findPr(fx.repo, "feat/a")).toMatchObject({ pr: { number: 7 } });
  });
});

test.each(["git@github.com:team/gitlab.git", "https://github.corp.test/team/app", "/some/folder"])(
  "other projects still go to gh: %s",
  async (remote) => {
    const fx = on(remote);
    fx.setPr("feat/a", "OPEN");
    fx.setMr("feat/a", "merged");
    expect(await findPr(fx.repo, "feat/a")).toMatchObject({ pr: { state: "OPEN" } });
  },
);

// Locked is what GitLab calls it while the merge runs, which can still fail.
test.each([
  ["opened", "OPEN", true],
  ["locked", "OPEN", true],
  ["merged", "MERGED", true],
  ["closed", "CLOSED", false],
] as const)("an MR that is %s counts as %s", async (state, counts, passes) => {
  const fx = onGitLab();
  fx.setMr("feat/a", state);
  const url = `https://${HOST}/team/app/-/merge_requests/7`;
  expect(await findPr(fx.repo, "feat/a")).toEqual({ pr: { number: 7, state: counts, url } });
  expect(fx.exec(["sh", "-c", prCheck("feat/a", HOST)]).code).toBe(passes ? 0 : 1);
});

test("no MR, and an answer that makes no sense", async () => {
  const fx = onGitLab();
  expect(await findPr(fx.repo, "feat/a")).toEqual({ pr: "none" });
  expect(fx.exec(["sh", "-c", prCheck("feat/a", HOST)]).code).toBe(1);
  fx.setMr("feat/a", "new" as "opened");
  expect(await findPr(fx.repo, "feat/a")).toMatchObject({ pr: "unknown", service: "GitLab" });
});

test("a merged MR finishes its effort", async () => {
  const fx = onGitLab();
  fx.setMr("feat/a", "merged");
  const view = await deriveState(fx.repo, { checkBudgetMs: 0 });
  expect(view).toMatchObject({ efforts: [{ phase: "finished" }], warnings: [] });
});

describe("when glab fails, the reason is told, and GitHub is not blamed", () => {
  const warnings = async (fx: Fixture) => {
    const progress = await readProgress(fx.repo);
    await refreshProgress(fx.repo, progress, {
      again: false,
      signal: new AbortController().signal,
    });
    const view = await deriveState(fx.repo, { checkBudgetMs: 0 });
    const { warnings } = await prepareWorktree(fx.repo, view, view.efforts[0]!, "HEAD");
    const all = [...view.warnings, ...progress.problems, ...warnings];
    expect(all).toHaveLength(3);
    expect(all.join("\n")).not.toContain("GitHub");
    return all.slice(0, 2);
  };

  test.each([
    ["GET https://x/api/v4/projects/1: 401 {message: 401 Unauthorized}", LOGIN],
    ["404 Not Found", LOGIN],
    ["Bad Gateway", "Bad Gateway"],
    ["Unknown flag: --output", "Unknown flag: --output"],
  ])("%s", async (message, told) => {
    const fx = onGitLab();
    fx.failGlab(message);
    for (const text of await warnings(fx)) {
      expect(text).toContain("GitLab could not be reached");
      expect(text).toContain(told);
      expect(text).not.toContain("ERROR");
    }
  });

  test("without glab", async () => {
    const fx = onGitLab();
    fx.restrictPath(["tmux", "gh"]);
    for (const text of await warnings(fx)) expect(text).toContain("glab is not installed");
  });

  test("on a host that neither gh nor glab knows", async () => {
    const fx = on("git@code.example.test:team/app.git");
    fx.failGh(
      "none of the git remotes configured for this repository point to a known GitHub host.",
    );
    for (const text of await warnings(fx)) {
      expect(text).toContain("code.example.test could not be reached");
      expect(text).toContain("glab auth login --hostname code.example.test");
    }
  });
});

describe("/soyer:soyer warns on GitLab", () => {
  const warned = (fx: Fixture) => {
    const { code, stdout } = fx.cli(["orchestrator"]);
    expect(code).toBe(0);
    return stdout;
  };

  test("if glab is not logged in, and never about gh", () => {
    const fx = onGitLab();
    fx.failGh("You are not logged in");
    expect(warned(fx)).not.toContain("gh auth login");
    expect(fx.glabCalls().join()).toContain(`auth status --hostname ${HOST}`);
    fx.failGlab("401 Unauthorized");
    const text = warned(fx);
    expect(text).toContain(LOGIN);
    expect(text).not.toContain("GitHub");
  });

  test("if glab is missing", () => {
    const fx = onGitLab();
    fx.restrictPath(["bun", "tmux", "claude"]);
    const text = warned(fx);
    expect(text).toContain("glab is not installed, so Soyer cannot see merge requests");
    expect(text).not.toContain("gh is not installed");
  });
});

test("a cook's leg is done once its branch has an MR", async () => {
  const { fx, soyer } = await project();
  const origin = fx.addOrigin();
  // Git reaches the folder by ssh, as it would reach GitLab.
  const ssh = join(fx.root, "ssh");
  writeFileSync(ssh, `#!/bin/sh\nexec git upload-pack '${origin}'\n`);
  chmodSync(ssh, 0o755);
  Object.assign(process.env, { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: "ssh" });
  fx.git(["remote", "set-url", "origin", `git@${HOST}:team/app.git`]);
  expect(start(fx, soyer, "fix it", choice("fix/it"))).toMatchObject({ code: 0 });
  const { check } = efforts(fx)[0]!.legs[0]!;
  expect(check).toBe(prCheck("fix/it", HOST));
  expect((await fx.workers(1))[0]!.args.at(-1)).toContain(
    "So open a merge request from this branch",
  );
});

test("the PR check is known on both, and only for its own branch", () => {
  expect(isPrCheck(prCheck("fix/it"), "fix/it")).toBe(true);
  expect(isPrCheck(prCheck("fix/it", HOST), "fix/it")).toBe(true);
  expect(isPrCheck(prCheck("fix/it", HOST), "fix/other")).toBe(false);
  expect(isPrCheck("true", "fix/it")).toBe(false);
});
