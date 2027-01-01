# Ideation Learnings

Generalizable spec-gap and interview patterns captured from completed
ideation projects. Intake reads this file so recurring gaps inform future
questioning and spec generation. Each entry is dated and cites its
evidence; treat entries as hints, never as a substitute for gate evidence.

## 2026-12-31 — soyer

- **Pattern**: Specs described commands for the expected states only, and left out combinations that real use reaches.
  **Evidence**: Phase 2 "Launch — a live worker in any state" and "Start — branch without a worktree"; phase 3 "Settling — a tag of its own".
  **Spec/interview implication**: For each command that acts on live state, include a table of every state combination and what the command does in it.
