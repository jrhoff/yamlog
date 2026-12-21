/**
 * Progression, deload, rounding, and tidy CSV export engine.
 */

export function roundToIncrement(weight, increment = 2.5) {
  const inc = Number(increment) > 0 ? Number(increment) : 2.5;
  const rounded = Math.round(weight / inc) * inc;
  return Math.max(0, Math.round(rounded * 100) / 100);
}

/**
 * Parses a progression or failure_reset value:
 *   "2.5%" -> { type: 'percent', value: 2.5 }
 *   "2 reps" or "1 rep" -> { type: 'reps', value: 2 }
 *   5 or "5" or "5 lbs" -> { type: 'static', value: 5 }
 */
export function parseDeltaSpec(spec, fallback = { type: 'static', value: 5 }) {
  if (spec === null || spec === undefined || spec === '') return fallback;
  if (typeof spec === 'object' && spec.type && typeof spec.value === 'number') {
    return { type: spec.type, value: Math.abs(spec.value) };
  }
  if (typeof spec === 'number' && !Number.isNaN(spec)) {
    return { type: 'static', value: Math.abs(spec) };
  }
  const s = String(spec).trim();
  if (s.endsWith('%')) {
    const num = parseFloat(s.slice(0, -1));
    if (!Number.isNaN(num)) return { type: 'percent', value: Math.abs(num) };
  }
  if (/reps?$/i.test(s)) {
    const num = parseFloat(s.replace(/reps?$/i, '').trim());
    if (!Number.isNaN(num)) return { type: 'reps', value: Math.max(1, Math.round(Math.abs(num))) };
  }
  const num = parseFloat(s.replace(/lbs?$/i, '').trim());
  if (!Number.isNaN(num)) {
    return { type: 'static', value: Math.abs(num) };
  }
  return fallback;
}

export function formatDeltaSpec(spec) {
  const parsed = parseDeltaSpec(spec);
  if (parsed.type === 'percent') return `${parsed.value}%`;
  if (parsed.type === 'reps') return `${parsed.value} ${parsed.value === 1 ? 'rep' : 'reps'}`;
  return `${parsed.value} lbs`;
}

export function isDeloadWeek(weekNumber, deloadConfig) {
  const every = Number(deloadConfig?.every_weeks || 0);
  if (every <= 0) return false;
  return weekNumber > 0 && weekNumber % every === 0;
}

export function computeNextWorkingWeight(currentWeight, allPassed, exercise, program) {
  const inc = program.rounding_lbs || 2.5;
  const assisted = Boolean(exercise.assisted);
  const spec = allPassed
    ? parseDeltaSpec(exercise.progression ?? program.defaults.progression, { type: 'static', value: 5 })
    : parseDeltaSpec(exercise.failure_reset ?? program.defaults.failure_reset, { type: 'percent', value: 10 });

  // For normal exercises: pass increases weight, fail decreases weight.
  // For assisted exercises: pass decreases assistance weight, fail increases assistance weight.
  const shouldIncrease = assisted ? !allPassed : allPassed;

  let rawNext;
  if (spec.type === 'percent') {
    const delta = currentWeight * (spec.value / 100);
    rawNext = shouldIncrease ? currentWeight + delta : currentWeight - delta;
  } else {
    rawNext = shouldIncrease ? currentWeight + spec.value : currentWeight - spec.value;
  }

  let next = roundToIncrement(rawNext, inc);

  // If a small percentage change rounded back to the same weight, move by 1 increment
  if (shouldIncrease && spec.value > 0 && next <= currentWeight) {
    next = roundToIncrement(currentWeight + inc, inc);
  }
  if (!shouldIncrease && spec.value > 0 && next >= currentWeight && currentWeight > 0) {
    next = roundToIncrement(Math.max(0, currentWeight - inc), inc);
  }

  return next;
}

export function computeNextTargets(exercise, allPassed, program) {
  const spec = allPassed
    ? parseDeltaSpec(exercise.progression ?? program.defaults.progression, { type: 'static', value: 5 })
    : parseDeltaSpec(exercise.failure_reset ?? program.defaults.failure_reset, { type: 'percent', value: 10 });

  if (spec.type === 'reps') {
    const delta = Math.max(0, Math.round(spec.value));
    const nextReps = allPassed
      ? exercise.reps + delta
      : Math.max(1, exercise.reps - delta);
    return {
      nextWeight: exercise.current_weight,
      nextReps
    };
  }

  return {
    nextWeight: computeNextWorkingWeight(exercise.current_weight, allPassed, exercise, program),
    nextReps: exercise.reps
  };
}

export function validateAndNormalizeProgram(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('YAML must define a program object.');
  }
  if (!raw.name || typeof raw.name !== 'string') {
    throw new Error('Program must have a "name" field.');
  }
  if (!Array.isArray(raw.days) || raw.days.length === 0) {
    throw new Error('Program must have a non-empty "days" list.');
  }

  const rounding = Number(raw.rounding_lbs ?? 2.5);
  const durationWeeks = Math.max(1, Number(raw.duration_weeks ?? 12));
  const defaults = {
    progression: raw.defaults?.progression ?? '2.5%',
    failure_reset: raw.defaults?.failure_reset ?? '10%',
    rest_seconds: Number(raw.defaults?.rest_seconds ?? 120)
  };
  const deload = {
    every_weeks: Number(raw.deload?.every_weeks ?? 4),
    weight_percent: Number(raw.deload?.weight_percent ?? 60),
    sets_multiplier: Number(raw.deload?.sets_multiplier ?? 0.67)
  };

  const days = raw.days.map((d, dIdx) => {
    if (!d || !Array.isArray(d.exercises) || d.exercises.length === 0) {
      throw new Error(`Day #${dIdx + 1} must have a non-empty "exercises" list.`);
    }
    return {
      name: String(d.name || `Day ${dIdx + 1}`),
      exercises: d.exercises.map((ex, eIdx) => {
        if (!ex || !ex.name) {
          throw new Error(`Exercise #${eIdx + 1} in "${d.name || `Day ${dIdx + 1}`}" needs a name.`);
        }
        const startWeight = roundToIncrement(Number(ex.starting_weight ?? 45), rounding);
        return {
          id: `d${dIdx}_e${eIdx}`,
          name: String(ex.name),
          sets: Math.max(1, Number(ex.sets ?? 3)),
          reps: Math.max(1, Number(ex.reps ?? 5)),
          starting_weight: startWeight,
          current_weight: startWeight,
          assisted: Boolean(ex.assisted),
          progression: ex.progression ?? defaults.progression,
          failure_reset: ex.failure_reset ?? defaults.failure_reset,
          rest_seconds: Number(ex.rest_seconds ?? defaults.rest_seconds)
        };
      })
    };
  });

  return {
    id: `prog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: raw.name.trim(),
    units: 'lbs',
    duration_weeks: durationWeeks,
    rounding_lbs: rounding > 0 ? rounding : 2.5,
    defaults,
    deload,
    days,
    current_week: 1,
    next_day_index: 0,
    completed_sessions: 0,
    created_at: new Date().toISOString()
  };
}

export function buildSessionPlan(program, dayIndex) {
  const day = program.days[dayIndex];
  const deload = isDeloadWeek(program.current_week, program.deload);
  const weightPct = (program.deload?.weight_percent ?? 60) / 100;
  const setsMult = program.deload?.sets_multiplier ?? 0.67;

  return {
    programId: program.id,
    programName: program.name,
    week: program.current_week,
    durationWeeks: program.duration_weeks,
    dayIndex,
    dayName: day.name,
    isDeload: deload,
    deloadPercent: program.deload?.weight_percent ?? 60,
    roundingLbs: program.rounding_lbs,
    exercises: day.exercises.map((ex) => {
      let targetWeight = ex.current_weight;
      if (deload) {
        targetWeight = ex.assisted
          ? roundToIncrement(ex.current_weight * (2 - weightPct), program.rounding_lbs)
          : roundToIncrement(ex.current_weight * weightPct, program.rounding_lbs);
      }
      const targetSets = deload
        ? Math.max(1, Math.ceil(ex.sets * setsMult))
        : ex.sets;

      return {
        ...ex,
        workingWeight: ex.current_weight,
        targetWeight,
        targetSets,
        loggedSets: Array.from({ length: targetSets }, (_, i) => ({
          setNumber: i + 1,
          targetWeight,
          actualWeight: targetWeight,
          targetReps: ex.reps,
          actualReps: ex.reps,
          status: 'pending' // 'pending' | 'pass' | 'fail'
        }))
      };
    })
  };
}

function csvEscape(val) {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportTidyCSV(sessions) {
  const headers = [
    'session_id',
    'date_iso',
    'program_id',
    'program_name',
    'week',
    'is_deload',
    'day_name',
    'exercise_name',
    'is_assisted',
    'set_number',
    'working_weight_lbs',
    'target_weight_lbs',
    'actual_weight_lbs',
    'target_reps',
    'actual_reps',
    'status',
    'rest_seconds'
  ];

  const rows = [headers.join(',')];
  for (const s of sessions) {
    for (const ex of s.exercises) {
      for (const set of ex.loggedSets) {
        rows.push([
          s.id,
          s.completedAt,
          s.programId,
          s.programName,
          s.week,
          s.isDeload ? 'true' : 'false',
          s.dayName,
          ex.name,
          ex.assisted ? 'true' : 'false',
          set.setNumber,
          ex.workingWeight,
          set.targetWeight,
          set.actualWeight,
          set.targetReps,
          set.actualReps,
          set.status,
          ex.rest_seconds
        ].map(csvEscape).join(','));
      }
    }
  }
  return rows.join('\n');
}
