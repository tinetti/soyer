import { isSettling, SETTLE_LIMIT_S, START_LIMIT_S } from "./checks.ts";
import { isLaunched, isSoyer, unique } from "./cooks.ts";
import { exists } from "./processes.ts";
import { isLead, type Pane, tagPane, type TmuxClient } from "./tmux.ts";

/** Why a cook needs the user. The codes are kept in tags. */
export const REASONS = {
  question: "asked a question",
  permission: "wants permission",
  dialog: "shows a dialog",
  "check-failed": "check failed",
  "check-slow": "check did not finish",
  "check-broken": "check could not run",
  "no-wait": "stopped, and nothing will wake it",
  lost: "its effort's state is unknown",
  overdue: "its check result never came",
  "never-started": "never started",
  exited: "exited",
  stopped: "stopped",
};

export type NeedCode = keyof typeof REASONS;

export interface Need {
  code: string;
  text: string;
  /** In seconds since 1970. */
  since: number;
  /** Whether the user has visited its pane since. Then it no longer counts. */
  seen: boolean;
}

export interface CookStatus {
  kind: "needs" | "running" | "quiet";
  text: string;
  need?: Need;
}

const running = (text: string): CookStatus => ({ kind: "running", text });
const quiet = (text: string): CookStatus => ({ kind: "quiet", text });

/** What a pane's `seen` tag holds once the user has visited it for this need. */
export const seenKey = ({ code, since }: Pick<Need, "code" | "since">) => `${code}:${since}`;

function needs(pane: Pane, code: string, since: number): CookStatus {
  const text = Object.hasOwn(REASONS, code) ? REASONS[code as NeedCode] : "needs attention";
  const need = { code, text, since, seen: pane.seen === seenKey({ code, since }) };
  return { kind: "needs", text, need };
}

/**
 * The only place that decides whether a cook needs the user. `now` is in seconds since 1970. The
 * times of needs are the same at every look, because that is how a seen one is recognized.
 */
export function cookStatus(pane: Pane, now: number): CookStatus {
  return isLaunched(pane) ? launchedStatus(pane, now) : byHandStatus(pane);
}

/** What a cook shows in the middle of a turn. Empty if it is not known why it needs the user. */
const PROMPTS = ["question", "permission", "dialog", ""];

/**
 * Whether a cook may be changing its worktree. Claude Code does not tell when a prompt is answered,
 * so one that shows a prompt may be working too.
 */
export const mayWork = ({ kind, need }: CookStatus) =>
  kind === "running" || (need !== undefined && PROMPTS.includes(need.code));

function launchedStatus(pane: Pane, now: number): CookStatus {
  const working = pane.state === "working";
  if (pane.dead) {
    if (pane.state === "done") return quiet("done, exited");
    // The check of a worker that stopped and then exited will still report on it.
    if (working && isSettling(pane, now)) return running("checking");
    return needs(pane, "exited", Number(pane.deadAt));
  }
  switch (pane.state) {
    case "working":
      if (pane.settling === "") return running("working");
      if (isSettling(pane, now)) return running("checking");
      return needs(pane, "overdue", Number(pane.settling) + SETTLE_LIMIT_S);
    case "attention":
      return needs(pane, pane.need, Number(pane.since));
    case "idle":
      return quiet(isLead(pane) ? "waiting for its legs" : "idle");
    case "done":
      return quiet(isLead(pane) ? "every leg done" : "done");
    default: {
      const limit = Number(pane.startedAt) + START_LIMIT_S;
      return now > limit ? needs(pane, "never-started", limit) : running("starting");
    }
  }
}

function byHandStatus(pane: Pane): CookStatus {
  switch (pane.state) {
    case "working":
      return running("working");
    case "attention":
      return needs(pane, pane.need, Number(pane.since));
    case "stopped":
      return needs(pane, "stopped", Number(pane.since));
    default:
      return quiet("open");
  }
}

export interface BoardCook {
  pane: Pane;
  kind: "leg" | "lead" | "hand";
  status: CookStatus;
}

/**
 * The cooks that one Soyer's count covers: those launched for its project, in any tmux session, and
 * those opened by hand in its own.
 */
export function boardCooks(
  root: string,
  sessionId: string,
  panes: Pane[],
  now: number,
): BoardCook[] {
  const launched = unique(panes).filter((pane) => isLaunched(pane) && pane.root === root);
  const byHand = unique(panes.filter((pane) => pane.sessionId === sessionId)).filter(
    // ps would be certain, but is too slow to run every second.
    (pane) => !isLaunched(pane) && !isSoyer(pane) && !pane.dead && exists(Number(pane.cook)),
  );
  return [
    ...launched.map((pane) => ({ pane, kind: isLead(pane) ? "lead" : "leg" }) as const),
    ...byHand.map((pane) => ({ pane, kind: "hand" }) as const),
  ].map((cook) => ({ ...cook, status: cookStatus(cook.pane, now) }));
}

export function counts(cooks: BoardCook[]): { needs: number; running: number } {
  const count = (test: (status: CookStatus) => boolean) =>
    cooks.filter(({ status }) => test(status)).length;
  return {
    needs: count(({ need }) => need !== undefined && !need.seen),
    running: count(({ kind }) => kind === "running"),
  };
}

/** Marks the needs of panes that a focused client shows. Returns the cooks as they are now. */
export async function markSeen(cooks: BoardCook[], clients: TmuxClient[]): Promise<BoardCook[]> {
  const inView = new Set(
    clients.filter(({ focused, control }) => focused && !control).map(({ pane }) => pane),
  );
  return Promise.all(
    cooks.map(async (cook) => {
      const { pane, status } = cook;
      const { need } = status;
      if (!need || need.seen || !inView.has(pane.id)) return cook;
      const seen = seenKey(need);
      try {
        await tagPane(pane.id, { seen });
      } catch {
        // It has just been closed, or tmux is too busy. The next look will tell.
        return cook;
      }
      return {
        ...cook,
        pane: { ...pane, seen },
        status: { ...status, need: { ...need, seen: true } },
      };
    }),
  );
}

/** Where a project's Soyer is, and whether it still runs. */
export interface SoyerPlace {
  /** Undefined once its pane is closed. */
  pane?: string;
  running: boolean;
}

export function soyerOf(root: string, panes: Pane[]): SoyerPlace {
  const pane = panes.find((pane) => pane.role === "orchestrator" && pane.root === root);
  if (!pane) return { running: false };
  const { id, dead, orchestrator } = pane;
  // As in isSoyer(), it may not be known which claude it is.
  return { pane: id, running: !dead && (orchestrator === "" || exists(Number(orchestrator))) };
}
