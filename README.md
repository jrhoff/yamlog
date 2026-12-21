# YamLog

An offline-first, YAML-driven Progressive Web App (PWA) for tracking gym workouts—designed to run directly on Android/Pixel (via GitHub Pages + "Add to Home Screen") with zero backend and zero build step.

## Features

- **In-App Workout Builder & 2-Way YAML:** Create and edit multi-day programs visually (with collapsible days/exercises, duplicate, and reorder) or import/export `.yaml` configs.
- **Auto-Progression & Failure Resets:** Supports static weight (`lbs`), percentage (`%`), and `reps` progression/reset rules per exercise, with configurable plate rounding (`2.5` or `5 lbs`).
- **Assisted Exercise Polarity:** Mark exercises like assisted pull-ups (`assisted: true`) so passing *decreases* assistance weight, failing *increases* it, and deloads add assistance.
- **Automatic Deload Weeks:** Automatically flags deload weeks (e.g., every 4th week) and scales working weights and set volume while preserving working weights for the following week.
- **Gym-Ready Active Workout UI:** Separate `✓` / `✕` set buttons, unlogged-set badges, resumable in-progress workouts, background-proof wall-clock rest timer (`⏱`), and a barbell plate calculator (`🏋`).
- **Progress Charts & Data Export:** Zero-dependency inline SVG charts (weight progression & session volume), Tidy CSV export (one row per set, ready for `pandas`/DuckDB), and full JSON backup/restore.

## Quick Start (Local Dev)

No Node.js or build tools required—serve the root directory with any static HTTP server:

```bash
python3 -m http.server 8765
```

Then open `http://localhost:8765/`.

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
  progression: "2.5%"      # "2.5%", 5 (lbs), or "1 rep" / "2 reps"
  failure_reset: "10%"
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
        progression: 5
        failure_reset: "10%"
        rest_seconds: 150
      - name: "Assisted Pull-Up"
        sets: 3
        reps: 8
        starting_weight: 40
        assisted: true
        progression: 5
```

## Project Structure

- `index.html` — App shell, modals (YAML import, Plate Calculator), and bottom nav
- `styles.css` — Mobile-first dark theme
- `js/yaml.js` — Zero-dependency YAML parser (`parseYAML`) and serializer (`programToYAML`)
- `js/engine.js` — Progression, deload, rounding, assisted polarity, and Tidy CSV export
- `js/storage.js` — `localStorage` persistence (`yamlog_state_v1`) and JSON backup/restore
- `js/app.js` — UI rendering, Workout Builder, active workout, wall-clock timer, and SVG charts
- `sw.js` / `manifest.webmanifest` / `icon.svg` — Offline PWA service worker, manifest, and 8-bit icon
- `docs/ARCHITECTURE.md` — Technical notes, invariants, and gotchas for agents and contributors
