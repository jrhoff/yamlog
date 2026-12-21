# Workout Progression Models Specification

This document defines standard strength and hypertrophy progression models for automated workout programming. Each model evaluates a completed exercise log (`sets`, `target_reps`, `actual_reps[]`, `weight`, and optional `rir`) to compute the prescribed targets for the next session.

---

## 1. Linear Progression (Single Progression)

**Core Concept:** Keep sets and reps static; increase load every successful session.

* **Best For:** Heavy bilateral compound lifts (e.g., Front Squat, Bench Press, Overhead Press, Romanian Deadlift).
* **Required Config:**
  * `target_sets` (e.g., `4`)
  * `target_reps` (e.g., `5`)
  * `weight_increment` (e.g., `5.0` lbs for lower body, `2.5`–`5.0` lbs for upper body)
  * `deload_threshold` (e.g., `2` consecutive failed sessions)
  * `deload_percent` (e.g., `0.10` for a 10% reset)
* **Progression Rules:**
  1. **Success:** Every set meets or exceeds `target_reps` with acceptable form (`actual_reps[i] >= target_reps` for all `i`).
     * *Next Session:* `weight = current_weight + weight_increment`, keep `target_reps` unchanged, reset `consecutive_failures = 0`.
  2. **First Miss (Strike 1):** One or more sets fall short of `target_reps`, and `consecutive_failures < deload_threshold`.
     * *Next Session:* Repeat `current_weight` and `target_reps`; increment `consecutive_failures`.
  3. **Stall (Strike 2+):** Repeated miss reaches `deload_threshold`.
     * *Next Session:* `weight = round_to_plate(current_weight * (1 - deload_percent))`, reset `consecutive_failures = 0`, and rebuild upward.

---

## 2. Double Progression

**Core Concept:** Progress **repetitions first** within a defined rep range at a fixed weight; progress **load second** once every set reaches the top of the range.

* **Best For:** Unilateral lifts, upper-back pulls, dumbbells, cables, and isolation work where 5-lb jumps represent a large percentage increase (e.g., Reverse Lunges, Pull-Ups, Rows, Rear Delt Flyes).
* **Required Config:**
  * `target_sets` (e.g., `4`)
  * `min_reps` (e.g., `8`)
  * `max_reps` (e.g., `12`)
  * `weight_increment` (e.g., `5.0` lbs)
* **Progression Rules:**
  1. **Climb Reps:** If all sets hit at least `min_reps`, but at least one set is below `max_reps`:
     * *Next Session:* Keep `current_weight`. User aims to add 1–2 total reps across sets (e.g., `8, 8, 8, 8` → `9, 9, 8, 8` → `10, 9, 9, 9`) until all sets reach `max_reps`.
  2. **Bump Weight:** Every set reaches `max_reps` (`actual_reps[i] >= max_reps` for all `i`).
     * *Next Session:* `weight = current_weight + weight_increment`; reset target reps across all sets back to `min_reps`.
  3. **Underperformance:** Any set drops below `min_reps`.
     * *Next Session:* Hold `current_weight` and `min_reps` until all sets clear `min_reps` cleanly.

---

## 3. Dynamic Double Progression (Set-by-Set)

**Core Concept:** A per-set variant of Double Progression where each set advances in weight independently as soon as *that specific set* hits `max_reps`.

* **Best For:** Movements with steep inter-set fatigue drop-offs (e.g., Chin-Ups, Dips, Lateral Raises) where waiting for Set 4 to hit 12 reps holds Set 1 back at submaximal effort.
* **Required Config:**
  * `target_sets`, `min_reps`, `max_reps`, `weight_increment`
* **Progression Rules:**
  * Evaluate each set index `i` independently:
    * If `actual_reps[i] >= max_reps`: Set `i` increases to `weight[i] + weight_increment` and resets to `min_reps` next session.
    * Otherwise: Set `i` keeps `weight[i]` and aims to add `+1` rep.
  * *Example progression across sessions:*
    * Session 1: `12, 10, 9` @ 30 lbs
    * Session 2: `8` @ 35 lbs, `11, 10` @ 30 lbs

---

## 4. Triple Progression

**Core Concept:** Progress three variables sequentially: **Reps → Sets → Load**.

* **Best For:** Intermediate hypertrophy blocks, bodyweight exercises, or dumbbell movements with large weight jumps (e.g., 5-lb increments on 15-lb dumbbells = 33% jump).
* **Required Config:**
  * `min_sets` (e.g., `3`), `max_sets` (e.g., `4`)
  * `min_reps` (e.g., `8`), `max_reps` (e.g., `12`)
  * `weight_increment`
* **Progression Rules:**
  1. **Step 1 (Reps):** At `min_sets` and `current_weight`, climb from `min_reps` to `max_reps` on all sets (`3 × 8` → `3 × 12`).
  2. **Step 2 (Sets):** Once `min_sets × max_reps` is achieved, add 1 set (`4 × 10–12`) at the same `current_weight` until `max_sets × max_reps` (`4 × 12`) is achieved.
  3. **Step 3 (Load):** Increase `weight = current_weight + weight_increment`, reset sets to `min_sets`, and reset reps to `min_reps` (`3 × 8`).

---

## 5. Autoregulated Progression (RIR / RPE-Based)

**Core Concept:** Adjust load based on proximity to failure (**Reps in Reserve**, or RIR) rather than strict rep completion alone, accounting for daily recovery fluctuations.

* **Best For:** Experienced lifters, fluctuating schedules, or days when sleep/stress varies significantly.
* **Required Config:**
  * `target_sets`, `target_reps` (or range)
  * `target_rir` (e.g., `2` RIR)
  * `weight_increment`
* **Progression Rules:**
  * User logs `actual_reps` and `actual_rir` on the final working set (or average across sets):
    * **Too Easy (`actual_reps >= target_reps` AND `actual_rir >= target_rir + 1`):** Increase weight by `weight_increment` next session.
    * **On Target (`actual_reps >= target_reps` AND `actual_rir == target_rir`):** Hold weight or make a micro-increment (`+2.5` lbs).
    * **Too Hard (`actual_reps < target_reps` OR `actual_rir == 0`):** Hold weight (or reduce by 2.5–5% if reps fell short).

---

## 6. Step / Wave Loading (Multi-Week Undulating)

**Core Concept:** Cycle intensity and volume across a fixed 3-to-4-week block, then start the next wave slightly heavier than the previous wave.

* **Best For:** Breaking intermediate plateaus on primary barbell lifts when straight linear progression stalls.
* **Required Config:**
  * `wave_length` (e.g., `3` weeks)
  * `base_weight`, `step_increment` (e.g., `+10` lbs/week), `wave_increment` (e.g., `+5` lbs per cycle)
* **Progression Rules:**
  * **Week 1:** `4 × 8` @ `base_weight`
  * **Week 2:** `4 × 6` @ `base_weight + step_increment`
  * **Week 3:** `4 × 4` @ `base_weight + (2 * step_increment)`
  * **Week 4 (New Wave):** Reset reps to `4 × 8` at `base_weight + wave_increment`.

---

## App Schema Summary

| Model ID | Variables Progressed | Typical Exercise Category | Core State Fields |
| :--- | :--- | :--- | :--- |
| `linear` | Weight | Heavy bilateral compounds | `target_sets`, `target_reps`, `weight_increment`, `consecutive_failures` |
| `double` | Reps → Weight | Accessories, rows, lunges, pull-ups | `target_sets`, `min_reps`, `max_reps`, `weight_increment` |
| `dynamic_double` | Per-set Reps → Weight | High-fatigue upper/isolation lifts | `set_weights[]`, `min_reps`, `max_reps`, `weight_increment` |
| `triple` | Reps → Sets → Weight | Dumbbells with large jumps / hypertrophy | `min_sets`, `max_sets`, `min_reps`, `max_reps`, `weight_increment` |
| `autoregulated_rir` | Weight via RIR feedback | Any lift with RIR logging enabled | `target_sets`, `target_reps`, `target_rir`, `weight_increment` |
| `wave_loading` | Reps & Weight across weeks | Plateaued main barbell lifts | `wave_week`, `base_weight`, `step_increment`, `wave_increment` |