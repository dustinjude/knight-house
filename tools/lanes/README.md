# Lanes

A small local daemon that queues heavy jobs (Cycles renders, Substance exports, Unreal compiles,
agent sessions) against a memory budget, and runs each one inside its lane's own git worktree.

## Why

Four parallel workstreams on one machine will each happily take 12–24 GB. Lanes makes every
heavy job declare its peak memory up front and only starts it when it fits.

## Rules

A queued job starts when all of these hold:

1. **Lane slot.** An *exclusive* job (render, export, compile: anything that writes build
   outputs into the worktree) needs its lane to have no other exclusive job running.
   Non-exclusive jobs (`agent-session`, `node`) only reserve memory.
2. **Budget.** Declared memory of all running jobs plus this one fits in the budget
   (default: total RAM minus a 15% / 4 GB reserve).
3. **Live memory.** What the OS reports as available, minus memory running jobs have reserved
   but not yet allocated, still leaves `minFreeMb` after this job.

Order is priority, then age. Small jobs may start ahead of a job that is waiting for memory,
until that job has waited `starvationSec` (10 min); after that nothing jumps it.

If system memory drops below `criticalFreeMb` anyway (a job used more than it declared), the
daemon stops the lowest-priority, most recently started job and requeues it once.

## Commands

```
lanes init                          create lane branches + worktrees (safe to re-run)
lanes daemon                        run the queue (one per machine)
lanes status [--json]
lanes run    --lane L (--profile P | --mem 12G) [--priority n] [--label t] [--cwd rel] [--shell] -- cmd...
lanes submit ...same options...     queue and return the job id
lanes logs <job> [-f] | lanes cancel <job> | lanes stop
```

`lanes run` blocks until the job finishes, streams its log, and exits with its exit code, so it
can wrap any command in a script or an agent session.

## Configuration

`lanes.config.json`: port, worktree location (`../knight-house-lanes` beside the main checkout),
lanes, memory limits, and profiles. The profile sizes are starting guesses; after a few real
runs compare them with the `peak` column in `lanes status` and adjust.

State and job logs live in `.lanes/` in the main checkout (git-ignored). The daemon and CLI work
the same from inside any lane worktree.

## Limits

- Tested on Linux. Windows process-tree sampling (PowerShell) and kill (`taskkill /T`) are
  written but have not been run on a Windows machine yet.
- Memory accounting is by declared size plus sampled RSS; it does not see GPU memory. Two GPU
  renders at once can still exhaust VRAM, so keep `cycles-render` and `ue-editor` large enough
  that they do not overlap, or give them the same lane.
- If the daemon is restarted, jobs that were running are reported as `interrupted`, not resumed.
