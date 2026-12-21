# YamLog Architecture & Contributor Guide

This document captures key design decisions, state schemas, and invariants so future agents, models, or contributors can safely extend YamLog without breaking offline or gym-floor behavior.

## Core Principles

1. **Zero Build Step & Zero External Dependencies:** Pure HTML, CSS, and ES Modules JS. Do not introduce npm/bundlers or external CDN scripts unless explicitly requested—this guarantees instant offline loading in the gym and trivial GitHub Pages hosting.
2. **Offline-First PWA:** All app assets are cached by `sw.js`, and all user data lives in `localStorage` under `yamlog_state_v2`.
3. **Mobile-First Ergonomics:** Large tap targets, dark high-contrast surfaces, collapsible builder sections, and minimal typing required mid-workout.

## State Schema (`localStorage` key: `yamlog_state_v2`)

```json
{
  "programs": [ /* normalized program objects with current_week, next_day_index, days[].exercises[].current_weight */ ],
  "sessions": [ /* completed workout logs, newest first */ ],
  "inProgress": {
    "<programId>": { /* activeSession draft persisted on first logged set or weight/rep edit */ }
  },
  "timer": {
    "endTime": 1700000000000,
    "total": 120
  }
}
```

## Critical Invariants & Gotchas

### 1. Service Worker Caching (`sw.js`)
- `sw.js` uses a **network-first with offline cache fallback** strategy so updates appear immediately when online while still working offline.
- **Gotcha:** Whenever you add new files to the app, add them to `ASSETS` in `sw.js` and bump `CACHE_NAME` (e.g., `yamlog-v3` → `yamlog-v4`) so old caches are purged on activation.

### 2. Background-Proof Rest Timer (`js/app.js`)
- Mobile browsers throttle or pause `setInterval` when the app is minimized.
- **Invariant:** Never decrement a counter in `setInterval`. Always compute remaining time from wall-clock `timerEndTime - Date.now()`, persist `{ endTime, total }` in `state.timer`, and re-sync on `visibilitychange`.

### 3. Assisted Exercise Polarity (`js/engine.js`)
- Exercises with `assisted: true` invert **weight** direction only:
  - **Pass:** decreases assistance weight (floored at `0 lbs`).
  - **Fail:** increases assistance weight.
  - **Deload:** increases assistance weight (`current_weight * (2 - weightPct)`).
- **Invariant:** `reps` progression is **never** inverted by `assisted: true` (more reps is always harder).

### 4. Progression Strategy & Rounding (`js/progression.js`, `js/engine.js`)
- `PROGRESSION_MODELS` in `js/progression.js` defines the pluggable strategy registry from `docs/PROGRESSION.md`:
  - Implemented: `none` ("No Progression"), `linear` (strike-based deload), `double` (rep range climb → weight bump).
  - Planned stubs (pass-through): `dynamic_double`, `triple`, `autoregulated_rir`, `wave_loading`.
- `defaults.progression_model` sets the program default; each exercise can inherit it or override `ex.progression.model`, and persists per-exercise parameters in `ex.progression` and runtime state in `ex.progression_state` (`consecutive_failures`, `last_actual_reps`, etc.).
- Weight increments support both static `lbs` (e.g. `5`) and percentage strings (e.g. `"2.5%"`), rounded to `program.rounding_lbs` with a one-increment nudge safeguard so small percentages never stall at the same weight.
- For `double` progression in the active workout, users enter `actualReps` directly: `>= max_reps` highlights green (`status: 'pass'`), `min_reps..max_reps-1` marks in-range (`status: 'climb'`), and `< min_reps` marks underperforming (`status: 'fail'`).
- **Current behavior:** Next session's target weight is calculated from `day.exercises[idx].current_weight` (the scheduled target), while History, Progress charts, and Tidy CSV record the user's `actualWeight` per set.

### 5. Resumable In-Progress Workouts (`js/app.js`)
- `persistActiveSessionIfStarted()` saves `activeSession` to `state.inProgress[programId]` as soon as any set is marked `pass`/`fail` or any weight/rep input is edited.
- Exiting a workout or switching tabs preserves `inProgress`; finishing or clicking **Discard** deletes it.

### 6. Tidy CSV Contract (`js/engine.js`)
- `exportTidyCSV` outputs long/tidy format (one row per set) intended for `pandas` / DuckDB analysis.
- Keep column names stable (`session_id, date_iso, program_id, program_name, week, is_deload, day_name, exercise_name, is_assisted, set_number, working_weight_lbs, target_weight_lbs, actual_weight_lbs, target_reps, actual_reps, status, rest_seconds, progression_model, min_reps, max_reps, consecutive_failures`); append new columns at the end if needed.
