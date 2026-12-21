/**
 * Program normalization, session planning, deload, rounding, and tidy CSV export engine.
 */

import {
  roundToIncrement,
  PROGRESSION_MODELS,
  normalizeProgressionConfig,
  createInitialProgressionState,
  buildExerciseSessionSets,
  evaluateExerciseProgression,
  formatProgressionSummary
} from './progression.js';

export { roundToIncrement, evaluateExerciseProgression, formatProgressionSummary };

export function isDeloadWeek(weekNumber, deloadConfig) {
  const every = Number(deloadConfig?.every_weeks || 0);
  if (every <= 0) return false;
  return weekNumber > 0 && weekNumber % every === 0;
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
  const rawModel = String(raw.defaults?.progression_model ?? 'none').trim() || 'none';
  if (!PROGRESSION_MODELS[rawModel]) {
    throw new Error(`Unknown defaults.progression_model "${rawModel}".`);
  }

  const defaults = {
    progression_model: rawModel,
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
        const sets = Math.max(1, Number(ex.sets ?? 3));
        const startWeight = roundToIncrement(Number(ex.starting_weight ?? 45), rounding);
        const baseReps = Math.max(1, Number(ex.reps ?? 5));
        const progression = normalizeProgressionConfig(
          ex.progression,
          { sets, reps: baseReps, starting_weight: startWeight },
          defaults.progression_model
        );
        const reps =
          progression.model === 'double'
            ? progression.min_reps
            : baseReps;
        const progressionState =
          ex.progression_state && typeof ex.progression_state === 'object'
            ? structuredClone(ex.progression_state)
            : createInitialProgressionState(progression, { sets, reps, starting_weight: startWeight });

        return {
          id: `d${dIdx}_e${eIdx}`,
          name: String(ex.name),
          sets,
          reps,
          starting_weight: startWeight,
          current_weight: roundToIncrement(Number(ex.current_weight ?? startWeight), rounding),
          assisted: Boolean(ex.assisted),
          rest_seconds: Number(ex.rest_seconds ?? defaults.rest_seconds),
          progression,
          progression_state: progressionState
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

      const loggedSets = buildExerciseSessionSets(ex, targetSets, targetWeight);

      return {
        ...ex,
        workingWeight: ex.current_weight,
        targetWeight,
        targetSets,
        progressionSummary: formatProgressionSummary(ex),
        loggedSets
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
    'rest_seconds',
    'progression_model',
    'min_reps',
    'max_reps',
    'consecutive_failures'
  ];

  const rows = [headers.join(',')];
  for (const s of sessions) {
    for (const ex of s.exercises) {
      const model = ex.progression?.model ?? 'none';
      const minReps = model === 'double' ? ex.progression?.min_reps ?? '' : '';
      const maxReps = model === 'double' ? ex.progression?.max_reps ?? '' : '';
      const strikes =
        model === 'linear' || model === 'double'
          ? ex.progression_state?.consecutive_failures ?? 0
          : '';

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
          ex.rest_seconds,
          model,
          minReps,
          maxReps,
          strikes
        ].map(csvEscape).join(','));
      }
    }
  }
  return rows.join('\n');
}
