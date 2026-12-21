/**
 * Pluggable workout progression models registry based on docs/PROGRESSION.md.
 *
 * Fully implemented:
 *   - none (No Progression: targets repeat unchanged)
 *   - linear (Single Progression: weight_increment lbs/%, strike-based deload)
 *   - double (Double Progression: rep range climb -> weight bump lbs/%)
 *
 * Registered stubs (architecture ready, pass-through evaluation):
 *   - dynamic_double
 *   - triple
 *   - autoregulated_rir
 *   - wave_loading
 */

export function roundToIncrement(weight, increment = 2.5) {
  const inc = Number(increment) > 0 ? Number(increment) : 2.5;
  const rounded = Math.round(weight / inc) * inc;
  return Math.max(0, Math.round(rounded * 100) / 100);
}

/**
 * Parses a weight increment specification:
 *   "2.5%" -> { type: 'percent', value: 2.5 }
 *   5 or "5" or "5 lbs" -> { type: 'static', value: 5 }
 *   { type: 'percent'|'static', value: number } -> normalized copy
 */
export function parseWeightIncrement(spec, fallback = { type: 'static', value: 5 }) {
  if (spec === null || spec === undefined || spec === '') return { ...fallback };
  if (typeof spec === 'object' && (spec.type === 'percent' || spec.type === 'static')) {
    const val = Number(spec.value);
    if (!Number.isNaN(val)) {
      return { type: spec.type, value: Math.max(0, Math.abs(val)) };
    }
  }
  if (typeof spec === 'number' && !Number.isNaN(spec)) {
    return { type: 'static', value: Math.max(0, Math.abs(spec)) };
  }
  const s = String(spec).trim();
  if (s.endsWith('%')) {
    const num = parseFloat(s.slice(0, -1));
    if (!Number.isNaN(num)) return { type: 'percent', value: Math.max(0, Math.abs(num)) };
  }
  const num = parseFloat(s.replace(/lbs?$/i, '').trim());
  if (!Number.isNaN(num)) {
    return { type: 'static', value: Math.max(0, Math.abs(num)) };
  }
  return { ...fallback };
}

export function weightIncrementToConfig(spec) {
  const parsed = parseWeightIncrement(spec);
  if (parsed.type === 'percent') return `${parsed.value}%`;
  return parsed.value;
}

export function formatWeightIncrement(spec) {
  const parsed = parseWeightIncrement(spec);
  if (parsed.type === 'percent') return `${parsed.value}%`;
  return `${parsed.value} lbs`;
}

/**
 * Parses a deload percent (accepts 0.10, "10%", or 10 -> decimal 0.10).
 */
export function parseDeloadPercent(val, fallback = 0.10) {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'string' && val.trim().endsWith('%')) {
    const num = parseFloat(val.trim().slice(0, -1));
    if (!Number.isNaN(num)) return Math.max(0, Math.min(0.95, num / 100));
  }
  const num = Number(val);
  if (Number.isNaN(num)) return fallback;
  // Values > 1 are treated as whole percentages (e.g., 10 -> 0.10)
  const decimal = num > 1 ? num / 100 : num;
  return Math.max(0, Math.min(0.95, decimal));
}

/**
 * Applies a weight increment (static lbs or percent) with plate rounding
 * and assisted-exercise polarity inversion.
 */
export function applyWeightIncrease(currentWeight, incrementSpec, roundingLbs = 2.5, assisted = false) {
  const inc = parseWeightIncrement(incrementSpec);
  const rounding = Number(roundingLbs) > 0 ? Number(roundingLbs) : 2.5;
  const delta = inc.type === 'percent' ? currentWeight * (inc.value / 100) : inc.value;

  // For normal lifts: harder = heavier (+delta).
  // For assisted lifts: harder = less assistance (-delta).
  const rawNext = assisted ? currentWeight - delta : currentWeight + delta;
  let next = roundToIncrement(rawNext, rounding);

  if (inc.value > 0) {
    if (!assisted && next <= currentWeight) {
      next = roundToIncrement(currentWeight + rounding, rounding);
    }
    if (assisted && next >= currentWeight && currentWeight > 0) {
      next = roundToIncrement(Math.max(0, currentWeight - rounding), rounding);
    }
  }
  return next;
}

/**
 * Applies a percentage deload with plate rounding and assisted polarity.
 */
export function applyDeloadReset(currentWeight, deloadPercent, roundingLbs = 2.5, assisted = false) {
  const pct = parseDeloadPercent(deloadPercent, 0.10);
  const rounding = Number(roundingLbs) > 0 ? Number(roundingLbs) : 2.5;

  // For normal lifts: deload = lighter. For assisted lifts: deload = more assistance.
  const rawNext = assisted ? currentWeight * (1 + pct) : currentWeight * (1 - pct);
  let next = roundToIncrement(rawNext, rounding);

  if (pct > 0) {
    if (!assisted && next >= currentWeight && currentWeight > 0) {
      next = roundToIncrement(Math.max(0, currentWeight - rounding), rounding);
    }
    if (assisted && next <= currentWeight) {
      next = roundToIncrement(currentWeight + rounding, rounding);
    }
  }
  return next;
}

function makeStubModel({ id, label, shortLabel, description, defaultConfig, initialState }) {
  return {
    id,
    label,
    shortLabel,
    description,
    implemented: false,
    defaultConfig,
    initialState,
    normalizeConfig(raw, exercise) {
      const base = defaultConfig(exercise);
      return { ...base, ...(raw && typeof raw === 'object' ? raw : {}), model: id };
    },
    buildSessionTargets(exercise, targetSets, targetWeight) {
      return Array.from({ length: targetSets }, (_, i) => ({
        setNumber: i + 1,
        targetWeight,
        actualWeight: targetWeight,
        targetReps: exercise.reps,
        actualReps: exercise.reps,
        status: 'pending'
      }));
    },
    evaluate() {
      return {
        outcome: 'unimplemented',
        exercisePatch: {},
        statePatch: {},
        summary: `${shortLabel} is planned (targets held)`
      };
    },
    formatSummary() {
      return `${shortLabel} (Coming soon)`;
    }
  };
}

export const PROGRESSION_MODELS = {
  none: {
    id: 'none',
    label: 'No Progression',
    shortLabel: 'No Progression',
    description: 'Workout targets remain the same for every session.',
    implemented: true,
    defaultConfig() {
      return { model: 'none' };
    },
    initialState() {
      return {};
    },
    normalizeConfig() {
      return { model: 'none' };
    },
    buildSessionTargets(exercise, targetSets, targetWeight) {
      return Array.from({ length: targetSets }, (_, i) => ({
        setNumber: i + 1,
        targetWeight,
        actualWeight: targetWeight,
        targetReps: exercise.reps,
        actualReps: exercise.reps,
        status: 'pending'
      }));
    },
    evaluate() {
      return {
        outcome: 'repeat',
        exercisePatch: {},
        statePatch: {},
        summary: 'No progression (repeated)'
      };
    },
    formatSummary() {
      return 'No Progression';
    }
  },

  linear: {
    id: 'linear',
    label: 'Linear (Single Progression)',
    shortLabel: 'Linear',
    description: 'Static sets/reps; add weight on success, hold on strike 1, deload on strike threshold.',
    implemented: true,
    defaultConfig() {
      return {
        model: 'linear',
        weight_increment: 5,
        deload_threshold: 2,
        deload_percent: 0.10
      };
    },
    initialState() {
      return {
        consecutive_failures: 0
      };
    },
    normalizeConfig(raw) {
      const cfg = raw && typeof raw === 'object' ? raw : {};
      const inc = weightIncrementToConfig(cfg.weight_increment ?? 5);
      const threshold = Math.max(1, Math.round(Number(cfg.deload_threshold ?? 2) || 2));
      const deloadPct = parseDeloadPercent(cfg.deload_percent ?? 0.10, 0.10);
      return {
        model: 'linear',
        weight_increment: inc,
        deload_threshold: threshold,
        deload_percent: deloadPct
      };
    },
    buildSessionTargets(exercise, targetSets, targetWeight) {
      return Array.from({ length: targetSets }, (_, i) => ({
        setNumber: i + 1,
        targetWeight,
        actualWeight: targetWeight,
        targetReps: exercise.reps,
        actualReps: exercise.reps,
        status: 'pending'
      }));
    },
    evaluate(exercise, loggedSets, program) {
      const cfg = exercise.progression;
      const state = exercise.progression_state || { consecutive_failures: 0 };
      const rounding = program.rounding_lbs || 2.5;
      const assisted = Boolean(exercise.assisted);
      const targetReps = Number(exercise.reps) || 1;

      const recorded = loggedSets.filter((st) => st.status !== 'pending');
      if (recorded.length === 0) {
        return { outcome: 'skipped', exercisePatch: {}, statePatch: {}, summary: 'No sets logged' };
      }

      const anyFailed = recorded.some(
        (st) => st.status === 'fail' || Number(st.actualReps) < targetReps
      );
      const allCompleted = recorded.length === loggedSets.length;

      if (!anyFailed && allCompleted) {
        const nextWeight = applyWeightIncrease(
          exercise.current_weight,
          cfg.weight_increment,
          rounding,
          assisted
        );
        return {
          outcome: 'advance',
          exercisePatch: { current_weight: nextWeight },
          statePatch: { consecutive_failures: 0 },
          summary: `${exercise.name}: ${exercise.current_weight} → ${nextWeight} lbs`
        };
      }

      if (!anyFailed && !allCompleted) {
        // Incomplete session without failures: don't advance or strike
        return {
          outcome: 'skipped',
          exercisePatch: {},
          statePatch: {},
          summary: `${exercise.name}: incomplete (held)`
        };
      }

      // One or more sets failed / fell short of target_reps
      const strikes = (Number(state.consecutive_failures) || 0) + 1;
      if (strikes < cfg.deload_threshold) {
        return {
          outcome: 'hold_strike',
          exercisePatch: {},
          statePatch: { consecutive_failures: strikes },
          summary: `${exercise.name}: strike ${strikes}/${cfg.deload_threshold} (held at ${exercise.current_weight} lbs)`
        };
      }

      const deloadWeight = applyDeloadReset(
        exercise.current_weight,
        cfg.deload_percent,
        rounding,
        assisted
      );
      return {
        outcome: 'deload',
        exercisePatch: { current_weight: deloadWeight },
        statePatch: { consecutive_failures: 0 },
        summary: `${exercise.name}: deloaded ${exercise.current_weight} → ${deloadWeight} lbs`
      };
    },
    formatSummary(exercise) {
      const cfg = exercise.progression;
      const sign = exercise.assisted ? '-' : '+';
      const deloadSign = exercise.assisted ? '+' : '-';
      const pct = Math.round(parseDeloadPercent(cfg.deload_percent, 0.10) * 100);
      return `Linear • ${sign}${formatWeightIncrement(cfg.weight_increment)} • deload ${cfg.deload_threshold}×/${deloadSign}${pct}%`;
    }
  },

  double: {
    id: 'double',
    label: 'Double Progression',
    shortLabel: 'Double',
    description: 'Climb reps within a range first; bump weight once every set hits max reps.',
    implemented: true,
    defaultConfig(exercise) {
      const baseReps = Math.max(1, Number(exercise?.reps) || 8);
      return {
        model: 'double',
        min_reps: baseReps,
        max_reps: baseReps + 4,
        weight_increment: 5,
        deload_threshold: 2,
        deload_percent: 0.10
      };
    },
    initialState() {
      return {
        last_actual_reps: null,
        consecutive_failures: 0
      };
    },
    normalizeConfig(raw, exercise) {
      const cfg = raw && typeof raw === 'object' ? raw : {};
      const defaultMin = Math.max(1, Number(exercise?.reps) || 8);
      const minReps = Math.max(1, Math.round(Number(cfg.min_reps ?? defaultMin) || defaultMin));
      const rawMax = cfg.max_reps !== undefined && cfg.max_reps !== null ? Number(cfg.max_reps) : minReps + 4;
      if (Number.isNaN(rawMax) || rawMax < minReps) {
        throw new Error(`Double progression requires max_reps (${rawMax}) >= min_reps (${minReps}).`);
      }
      const maxReps = Math.round(rawMax);
      const inc = weightIncrementToConfig(cfg.weight_increment ?? 5);
      const threshold = Math.max(1, Math.round(Number(cfg.deload_threshold ?? 2) || 2));
      const deloadPct = parseDeloadPercent(cfg.deload_percent ?? 0.10, 0.10);
      return {
        model: 'double',
        min_reps: minReps,
        max_reps: maxReps,
        weight_increment: inc,
        deload_threshold: threshold,
        deload_percent: deloadPct
      };
    },
    buildSessionTargets(exercise, targetSets, targetWeight) {
      const cfg = exercise.progression;
      const lastReps = Array.isArray(exercise.progression_state?.last_actual_reps)
        ? exercise.progression_state.last_actual_reps
        : [];
      return Array.from({ length: targetSets }, (_, i) => ({
        setNumber: i + 1,
        targetWeight,
        actualWeight: targetWeight,
        targetReps: cfg.max_reps,
        minReps: cfg.min_reps,
        maxReps: cfg.max_reps,
        lastActualReps: lastReps[i] ?? null,
        actualReps: '', // User enters actual reps performed
        status: 'pending'
      }));
    },
    evaluate(exercise, loggedSets, program) {
      const cfg = exercise.progression;
      const state = exercise.progression_state || { consecutive_failures: 0 };
      const rounding = program.rounding_lbs || 2.5;
      const assisted = Boolean(exercise.assisted);

      const entered = loggedSets.filter(
        (st) => st.actualReps !== '' && st.actualReps !== null && st.actualReps !== undefined && !Number.isNaN(Number(st.actualReps))
      );
      if (entered.length === 0) {
        return { outcome: 'skipped', exercisePatch: {}, statePatch: {}, summary: 'No sets logged' };
      }

      const repsList = entered.map((st) => Math.max(0, Math.round(Number(st.actualReps))));
      const anyUnder = repsList.some((r) => r < cfg.min_reps);
      const allEntered = entered.length === loggedSets.length;
      const allMaxed = allEntered && repsList.every((r) => r >= cfg.max_reps);

      if (allMaxed) {
        const nextWeight = applyWeightIncrease(
          exercise.current_weight,
          cfg.weight_increment,
          rounding,
          assisted
        );
        return {
          outcome: 'advance',
          exercisePatch: { current_weight: nextWeight, reps: cfg.min_reps },
          statePatch: { last_actual_reps: null, consecutive_failures: 0 },
          summary: `${exercise.name}: ${exercise.current_weight} → ${nextWeight} lbs (reset to ${cfg.min_reps} reps)`
        };
      }

      if (anyUnder) {
        const strikes = (Number(state.consecutive_failures) || 0) + 1;
        const threshold = Number(cfg.deload_threshold) || 2;
        if (strikes < threshold) {
          return {
            outcome: 'hold_strike',
            exercisePatch: { reps: cfg.min_reps },
            statePatch: { last_actual_reps: repsList, consecutive_failures: strikes },
            summary: `${exercise.name}: strike ${strikes}/${threshold} (held at ${exercise.current_weight} lbs)`
          };
        }
        const deloadWeight = applyDeloadReset(
          exercise.current_weight,
          cfg.deload_percent,
          rounding,
          assisted
        );
        return {
          outcome: 'deload',
          exercisePatch: { current_weight: deloadWeight, reps: cfg.min_reps },
          statePatch: { last_actual_reps: null, consecutive_failures: 0 },
          summary: `${exercise.name}: deloaded ${exercise.current_weight} → ${deloadWeight} lbs`
        };
      }

      if (!allEntered) {
        return {
          outcome: 'skipped',
          exercisePatch: {},
          statePatch: { last_actual_reps: repsList },
          summary: `${exercise.name}: incomplete (held)`
        };
      }

      return {
        outcome: 'climb_reps',
        exercisePatch: {},
        statePatch: { last_actual_reps: repsList, consecutive_failures: 0 },
        summary: `${exercise.name}: climb reps at ${exercise.current_weight} lbs (${repsList.join(', ')})`
      };
    },
    formatSummary(exercise) {
      const cfg = exercise.progression;
      const sign = exercise.assisted ? '-' : '+';
      const deloadSign = exercise.assisted ? '+' : '-';
      const pct = Math.round(parseDeloadPercent(cfg.deload_percent, 0.10) * 100);
      return `Double • ${cfg.min_reps}–${cfg.max_reps} reps • ${sign}${formatWeightIncrement(cfg.weight_increment)} • deload ${cfg.deload_threshold}×/${deloadSign}${pct}%`;
    }
  },

  dynamic_double: makeStubModel({
    id: 'dynamic_double',
    label: 'Dynamic Double (Set-by-Set)',
    shortLabel: 'Dynamic Double',
    description: 'Each set advances weight independently when that set hits max reps.',
    defaultConfig(exercise) {
      const baseReps = Math.max(1, Number(exercise?.reps) || 8);
      return {
        model: 'dynamic_double',
        min_reps: baseReps,
        max_reps: baseReps + 4,
        weight_increment: 5
      };
    },
    initialState(exercise) {
      const sets = Math.max(1, Number(exercise?.sets) || 3);
      const w = Number(exercise?.starting_weight ?? exercise?.current_weight ?? 45);
      return { set_weights: Array.from({ length: sets }, () => w) };
    }
  }),

  triple: makeStubModel({
    id: 'triple',
    label: 'Triple Progression',
    shortLabel: 'Triple',
    description: 'Progress sequentially: Reps → Sets → Weight.',
    defaultConfig(exercise) {
      const baseSets = Math.max(1, Number(exercise?.sets) || 3);
      const baseReps = Math.max(1, Number(exercise?.reps) || 8);
      return {
        model: 'triple',
        min_sets: baseSets,
        max_sets: baseSets + 1,
        min_reps: baseReps,
        max_reps: baseReps + 4,
        weight_increment: 5
      };
    },
    initialState() {
      return {};
    }
  }),

  autoregulated_rir: makeStubModel({
    id: 'autoregulated_rir',
    label: 'Autoregulated (RIR / RPE)',
    shortLabel: 'Autoregulated',
    description: 'Adjust load based on Reps in Reserve (RIR) feedback.',
    defaultConfig() {
      return {
        model: 'autoregulated_rir',
        target_rir: 2,
        weight_increment: 5
      };
    },
    initialState() {
      return {};
    }
  }),

  wave_loading: makeStubModel({
    id: 'wave_loading',
    label: 'Step / Wave Loading',
    shortLabel: 'Wave Loading',
    description: 'Cycle intensity and volume across a multi-week wave.',
    defaultConfig(exercise) {
      return {
        model: 'wave_loading',
        wave_length: 3,
        base_weight: Number(exercise?.starting_weight ?? exercise?.current_weight ?? 45),
        step_increment: 10,
        wave_increment: 5
      };
    },
    initialState(exercise) {
      return {
        wave_week: 1,
        base_weight: Number(exercise?.starting_weight ?? exercise?.current_weight ?? 45)
      };
    }
  })
};

export function listProgressionModels() {
  return Object.values(PROGRESSION_MODELS);
}

export function getProgressionModel(modelId) {
  return PROGRESSION_MODELS[modelId] || PROGRESSION_MODELS.none;
}

export function normalizeProgressionConfig(raw, exercise, fallbackModel = 'none') {
  const modelId =
    raw && typeof raw === 'object' && raw.model
      ? String(raw.model)
      : typeof raw === 'string' && raw.trim()
        ? raw.trim()
        : fallbackModel;

  if (!PROGRESSION_MODELS[modelId]) {
    throw new Error(`Unknown progression model "${modelId}".`);
  }
  return PROGRESSION_MODELS[modelId].normalizeConfig(raw, exercise);
}

export function createInitialProgressionState(config, exercise) {
  const model = getProgressionModel(config?.model);
  return model.initialState(exercise);
}

export function buildExerciseSessionSets(exercise, targetSets, targetWeight) {
  const model = getProgressionModel(exercise.progression?.model);
  return model.buildSessionTargets(exercise, targetSets, targetWeight);
}

export function evaluateExerciseProgression(exercise, loggedSets, program) {
  const model = getProgressionModel(exercise.progression?.model);
  return model.evaluate(exercise, loggedSets, program);
}

export function formatProgressionSummary(exercise) {
  const model = getProgressionModel(exercise.progression?.model);
  return model.formatSummary(exercise);
}
