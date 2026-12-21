# YamLog

An offline-first, YAML-driven Progressive Web App (PWA) for tracking gym workouts—designed to run directly on Android/Pixel (via GitHub Pages + "Add to Home Screen") with zero backend and zero build step.

## Features

- **In-App Workout Builder & 2-Way YAML:** Create and edit multi-day programs visually (with collapsible days/exercises, duplicate, and reorder) or import/export `.yaml` configs.
- **Pluggable Progression Models:** Program-level selection for **No Progression** (repeat targets), **Linear** (with strike-based deload threshold), and **Double Progression** (rep-range climb → weight bump), with both static `lbs` and percentage (`%`) increments and configurable plate rounding (`2.5` or `5 lbs`). Architecture stubs are included for Dynamic Double, Triple, Autoregulated (RIR), and Wave Loading (see `docs/PROGRESSION.md`).
- **Assisted Exercise Polarity:** Mark exercises like assisted pull-ups (`assisted: true`) so passing *decreases* assistance weight, failing *increases* it, and deloads add assistance.
- **Automatic Deload Weeks:** Automatically flags deload weeks (e.g., every 4th week) and scales working weights and set volume while preserving working weights for the following week.
- **Gym-Ready Active Workout UI:** Separate `✓` / `✕` set buttons, unlogged-set badges, resumable in-progress workouts, background-proof wall-clock rest timer (`⏱`), and a barbell plate calculator (`🏋`).
- **Progress Charts & Data Export:** Zero-dependency inline SVG charts (weight progression & session volume), Tidy CSV export (one row per set, ready for `pandas`/DuckDB), and full JSON backup/restore.

## Quick Start (Local Dev)

No Node.js or build tools required to run the app—serve the root directory with any static HTTP server:

```bash
python3 -m http.server 8765
```

Then open `http://localhost:8765/`.

For a repeatable local dev/test environment (including `python=3.12` and `nodejs` for running JS syntax checks and ES module unit tests), create the conda env from [environment.yaml](environment.yaml):

```bash
conda env create -f environment.yaml
conda activate yamlog
```

## Deployment (GitHub Pages + Pixel PWA)

1. Push to `main` on GitHub.
2. Enable **Settings → Pages → Branch: `main` / `(root)`**.
3. Open `https://<username>.github.io/yamlog/` in Chrome on Android and tap **⋮ → Add to Home screen → Install**.

## YAML Config Schema

See [sample-workout.yaml](sample-workout.yaml) for a full example:

```yaml
name: "Upper / Lower Strength"
units: "lbs"
duration_weeks: 12
rounding_lbs: 2.5

defaults:
  progression_model: "linear"   # "none" | "linear" | "double"
  rest_seconds: 120

deload:
  every_weeks: 4
  weight_percent: 60
  sets_multiplier: 0.67

days:
  - name: "Upper A"
    exercises:
      - name: "Barbell Bench Press"
        sets: 4
        reps: 5
        starting_weight: 135
        rest_seconds: 150
        progression:
          model: "linear"
          weight_increment: 5       # or "2.5%"
          deload_threshold: 2
          deload_percent: 0.1
      - name: "Assisted Pull-Up"
        sets: 3
        reps: 8
        starting_weight: 40
        assisted: true
        progression:
          model: "linear"
          weight_increment: 5
          deload_threshold: 2
          deload_percent: 0.1
```

## Project Structure

- `index.html` — App shell, modals (YAML import, Plate Calculator), and bottom nav
- `styles.css` — Mobile-first dark theme
- `js/yaml.js` — Zero-dependency YAML parser (`parseYAML`) and serializer (`programToYAML`)
- `js/progression.js` — Pluggable progression strategy registry (`none`, `linear`, `double`, plus stubs for future models)
- `js/engine.js` — Program validation, session planning, deload, rounding, and Tidy CSV export
- `js/storage.js` — `localStorage` persistence (`yamlog_state_v2`) and JSON backup/restore
- `js/app.js` — UI rendering, Workout Builder, active workout, wall-clock timer, and SVG charts
- `sw.js` / `manifest.webmanifest` / `icon.svg` — Offline PWA service worker, manifest, and 8-bit icon
- `docs/ARCHITECTURE.md` — Technical notes, invariants, and gotchas for agents and contributors
