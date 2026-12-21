import { parseYAML, programToYAML } from './yaml.js';
import {
  validateAndNormalizeProgram,
  buildSessionPlan,
  computeNextTargets,
  isDeloadWeek,
  formatDeltaSpec,
  parseDeltaSpec,
  exportTidyCSV
} from './engine.js';
import { loadState, saveState, exportStateJSON, importStateJSON } from './storage.js';

const SAMPLE_UPPER_LOWER = `name: "Upper / Lower Strength"
units: "lbs"
duration_weeks: 12
rounding_lbs: 2.5

defaults:
  progression: "2.5%"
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
      - name: "Barbell Row"
        sets: 4
        reps: 6
        starting_weight: 115
        progression: "2.5%"
        rest_seconds: 120
      - name: "Overhead Press"
        sets: 3
        reps: 8
        starting_weight: 75
        progression: 2.5
        rest_seconds: 120
  - name: "Lower A"
    exercises:
      - name: "Back Squat"
        sets: 4
        reps: 5
        starting_weight: 185
        progression: 5
        failure_reset: "10%"
        rest_seconds: 180
      - name: "Romanian Deadlift"
        sets: 3
        reps: 8
        starting_weight: 155
        progression: "5%"
        rest_seconds: 150`;

const SAMPLE_FULL_BODY = `name: "3-Day Full Body"
units: "lbs"
duration_weeks: 8
rounding_lbs: 5

defaults:
  progression: 5
  failure_reset: 10
  rest_seconds: 90

deload:
  every_weeks: 4
  weight_percent: 65
  sets_multiplier: 0.7

days:
  - name: "Full Body A"
    exercises:
      - name: "Goblet Squat"
        sets: 3
        reps: 10
        starting_weight: 50
        rest_seconds: 90
      - name: "Dumbbell Incline Press"
        sets: 3
        reps: 10
        starting_weight: 45
        rest_seconds: 90
      - name: "Pull-Ups (Assisted / Weighted)"
        sets: 3
        reps: 8
        starting_weight: 15
        progression: 5
        rest_seconds: 120`;

let state = loadState();
let currentTab = 'programs';
let activeSession = null;
let builderDraft = null; // null or { editingId: string|null, ...draftFields }
let progressFilterProgram = 'all';
let progressFilterExercise = '';

// Rest timer state (wall-clock based so it stays accurate when minimized)
let timerInterval = null;
let timerEndTime = 0;
let timerTotal = 0;

// DOM elements
const mainEl = document.getElementById('main-content');
const navBtns = document.querySelectorAll('.nav-btn');
const importModal = document.getElementById('import-modal');
const yamlTextarea = document.getElementById('yaml-textarea');
const yamlFileInput = document.getElementById('yaml-file-input');
const importError = document.getElementById('import-error');
const toastEl = document.getElementById('toast');

const timerBar = document.getElementById('rest-timer-bar');
const timerDisplay = document.getElementById('timer-display');
const timerFill = document.getElementById('timer-progress-fill');

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Ignore audio errors when autoplay is restricted
  }
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function getTimerRemaining() {
  if (!timerEndTime) return 0;
  return Math.max(0, Math.ceil((timerEndTime - Date.now()) / 1000));
}

function tickTimer() {
  const remaining = getTimerRemaining();
  if (remaining <= 0) {
    clearInterval(timerInterval);
    timerInterval = null;
    timerEndTime = 0;
    state.timer = null;
    saveState(state);
    renderTimer(0);
    playBeep();
    showToast('Rest complete — next set!');
    setTimeout(() => {
      if (!timerEndTime) {
        timerBar.classList.add('hidden');
        document.body.classList.remove('timer-active');
      }
    }, 2500);
  } else {
    renderTimer(remaining);
  }
}

function startRestTimer(seconds, customEndTime = null) {
  clearInterval(timerInterval);
  timerTotal = Math.max(1, seconds);
  timerEndTime = customEndTime || Date.now() + timerTotal * 1000;
  state.timer = { endTime: timerEndTime, total: timerTotal };
  saveState(state);

  timerBar.classList.remove('hidden');
  document.body.classList.add('timer-active');
  renderTimer(getTimerRemaining());

  timerInterval = setInterval(tickTimer, 250);
}

function stopRestTimer() {
  clearInterval(timerInterval);
  timerInterval = null;
  timerEndTime = 0;
  state.timer = null;
  saveState(state);
  timerBar.classList.add('hidden');
  document.body.classList.remove('timer-active');
}

function renderTimer(remaining = getTimerRemaining()) {
  timerDisplay.textContent = formatTime(remaining);
  const pct = timerTotal > 0 ? (remaining / timerTotal) * 100 : 0;
  timerFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

// Re-sync timer immediately when returning from another app or background tab
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && timerEndTime) {
    tickTimer();
  }
});

function hasAnyLoggedActivity(session) {
  if (!session) return false;
  return session.exercises.some((ex) =>
    ex.loggedSets.some(
      (st) =>
        st.status !== 'pending' ||
        st.actualWeight !== st.targetWeight ||
        st.actualReps !== st.targetReps
    )
  );
}

function persistActiveSessionIfStarted() {
  if (!activeSession) return;
  if (hasAnyLoggedActivity(activeSession)) {
    state.inProgress[activeSession.programId] = activeSession;
    saveState(state);
  }
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Plate calculator state
const PLATE_SIZES = [45, 35, 25, 10, 5, 2.5];
let plateBarWeight = 45;
let platePerSide = [];
let plateApplyCallback = null;

const plateModal = document.getElementById('plate-modal');
const plateTotalVal = document.getElementById('plate-total-val');
const plateTotalSub = document.getElementById('plate-total-sub');
const plateSleeve = document.getElementById('plate-sleeve');

function computeGreedyPlates(totalWeight, barWeight) {
  let rem = Math.max(0, (totalWeight - barWeight) / 2);
  const res = [];
  for (const p of PLATE_SIZES) {
    while (rem >= p - 0.001) {
      res.push(p);
      rem -= p;
    }
  }
  return res;
}

function renderPlateModal() {
  const perSideSum = platePerSide.reduce((a, b) => a + b, 0);
  const total = Math.round((plateBarWeight + perSideSum * 2) * 100) / 100;
  plateTotalVal.textContent = `${total} lbs`;
  plateTotalSub.textContent = `Bar: ${plateBarWeight} lbs • Per side: ${perSideSum} lbs`;

  document.querySelectorAll('.plate-bar-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.bar) === plateBarWeight);
  });

  if (platePerSide.length === 0) {
    plateSleeve.innerHTML = `<span style="font-size:0.78rem; color:var(--text-muted);">Tap plates below to add pairs (1 per side)</span>`;
  } else {
    plateSleeve.innerHTML = platePerSide
      .map(
        (p, idx) =>
          `<button class="plate-chip" type="button" data-rm-plate="${idx}" title="Click to remove">${p} lb ×</button>`
      )
      .join('');
    plateSleeve.querySelectorAll('[data-rm-plate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        platePerSide.splice(Number(btn.dataset.rmPlate), 1);
        renderPlateModal();
      });
    });
  }
}

function openPlateCalculator(currentWeight, onApply) {
  const w = Number(currentWeight) || 0;
  plateBarWeight = w >= 45 || w === 0 ? 45 : 0;
  platePerSide = computeGreedyPlates(w, plateBarWeight);
  plateApplyCallback = onApply;
  renderPlateModal();
  plateModal.classList.remove('hidden');
}

function closePlateCalculator() {
  plateModal.classList.add('hidden');
  plateApplyCallback = null;
}

document.getElementById('btn-close-plate').addEventListener('click', closePlateCalculator);
document.getElementById('btn-plate-clear').addEventListener('click', () => {
  platePerSide = [];
  renderPlateModal();
});
document.getElementById('btn-plate-apply').addEventListener('click', () => {
  const perSideSum = platePerSide.reduce((a, b) => a + b, 0);
  const total = Math.round((plateBarWeight + perSideSum * 2) * 100) / 100;
  if (plateApplyCallback) plateApplyCallback(total);
  closePlateCalculator();
});
document.querySelectorAll('.plate-bar-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    plateBarWeight = Number(btn.dataset.bar);
    renderPlateModal();
  });
});
document.querySelectorAll('.plate-add-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    platePerSide.push(Number(btn.dataset.plate));
    platePerSide.sort((a, b) => b - a);
    renderPlateModal();
  });
});

function render() {
  navBtns.forEach((b) => {
    b.classList.toggle('active', !activeSession && !builderDraft && b.dataset.tab === currentTab);
  });

  if (builderDraft) {
    renderBuilder();
  } else if (activeSession) {
    renderActiveWorkout();
  } else if (currentTab === 'programs') {
    renderPrograms();
  } else if (currentTab === 'progress') {
    renderProgress();
  } else {
    renderHistory();
  }
}

function renderPrograms() {
  if (state.programs.length === 0) {
    mainEl.innerHTML = `
      <div class="card empty-state">
        <h2>No workout programs yet</h2>
        <p>Build a custom workout right here, or import a YAML config to define your schedule, progression rates, failure resets, and automatic deload weeks.</p>
        <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
          <button id="empty-builder-btn" class="btn btn-primary">+ Create Program</button>
          <button id="empty-import-btn" class="btn btn-secondary">Import YAML</button>
          <button id="empty-quick-sample" class="btn btn-ghost">Load Sample</button>
        </div>
      </div>
    `;
    document.getElementById('empty-builder-btn').addEventListener('click', () => openBuilder(null));
    document.getElementById('empty-import-btn').addEventListener('click', openImportModal);
    document.getElementById('empty-quick-sample').addEventListener('click', () => {
      const prog = validateAndNormalizeProgram(parseYAML(SAMPLE_UPPER_LOWER));
      state.programs.push(prog);
      saveState(state);
      showToast(`Loaded "${prog.name}"`);
      render();
    });
    return;
  }

  mainEl.innerHTML = state.programs
    .map((prog) => {
      const deload = isDeloadWeek(prog.current_week, prog.deload);
      const inProg = state.inProgress?.[prog.id] || null;
      let inProgLogged = 0;
      let inProgTotal = 0;
      if (inProg) {
        inProg.exercises.forEach((ex) => {
          inProgTotal += ex.loggedSets.length;
          inProgLogged += ex.loggedSets.filter((st) => st.status !== 'pending').length;
        });
      }

      const dayButtons = prog.days
        .map(
          (d, idx) => `
          <button class="day-pill ${idx === prog.next_day_index ? 'is-next' : ''}"
                  data-action="start-day" data-prog="${prog.id}" data-day="${idx}">
            ${escapeHtml(d.name)}${idx === prog.next_day_index ? ' • Next' : ''}
          </button>`
        )
        .join('');

      return `
        <section class="card">
          <div class="program-header">
            <div>
              <h2 class="program-title">${escapeHtml(prog.name)}</h2>
              <div class="program-meta">
                <span class="badge">Week ${prog.current_week} / ${prog.duration_weeks}</span>
                <span class="badge">Round: ${prog.rounding_lbs} lbs</span>
                <span class="badge">Deload: q${prog.deload.every_weeks}w @ ${prog.deload.weight_percent}%</span>
                ${deload ? '<span class="badge badge-deload">⚡ DELOAD WEEK</span>' : ''}
                ${inProg ? `<span class="badge badge-pass">▶ In Progress: ${escapeHtml(inProg.dayName)} (${inProgLogged}/${inProgTotal})</span>` : ''}
              </div>
            </div>
            <div style="display:flex; gap:4px; align-items:center;">
              <button class="btn btn-ghost btn-xs" data-action="edit-prog" data-prog="${prog.id}" title="Edit program">Edit</button>
              <button class="btn btn-ghost btn-xs" data-action="export-yaml" data-prog="${prog.id}" title="Download YAML">YAML</button>
              <button class="btn btn-ghost btn-xs" data-action="delete-prog" data-prog="${prog.id}" title="Delete program">Delete</button>
            </div>
          </div>

          <div class="day-pills">${dayButtons}</div>

          <div class="program-footer">
            <div style="display:flex; gap:6px; align-items:center;">
              <button class="btn btn-ghost btn-xs" data-action="prev-week" data-prog="${prog.id}">← Wk</button>
              <button class="btn btn-ghost btn-xs" data-action="next-week" data-prog="${prog.id}">Wk →</button>
              ${inProg ? `<button class="btn btn-danger-soft btn-xs" data-action="discard-inprog" data-prog="${prog.id}">Discard</button>` : ''}
            </div>
            ${
              inProg
                ? `<button class="btn btn-primary btn-sm" data-action="resume-prog" data-prog="${prog.id}">
                     Resume ${escapeHtml(inProg.dayName)}
                   </button>`
                : `<button class="btn btn-primary btn-sm" data-action="start-day" data-prog="${prog.id}" data-day="${prog.next_day_index}">
                     Start ${escapeHtml(prog.days[prog.next_day_index]?.name || 'Workout')}
                   </button>`
            }
          </div>
        </section>
      `;
    })
    .join('');

  mainEl.querySelectorAll('[data-action="resume-prog"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const saved = state.inProgress?.[btn.dataset.prog];
      if (!saved) return;
      activeSession = saved;
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  mainEl.querySelectorAll('[data-action="discard-inprog"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      delete state.inProgress[btn.dataset.prog];
      saveState(state);
      showToast('In-progress workout discarded.');
      render();
    });
  });

  mainEl.querySelectorAll('[data-action="start-day"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = state.programs.find((p) => p.id === btn.dataset.prog);
      if (!prog) return;
      const dayIdx = Number(btn.dataset.day);
      const saved = state.inProgress?.[prog.id];
      if (saved && saved.dayIndex === dayIdx && saved.week === prog.current_week) {
        activeSession = saved;
      } else {
        activeSession = buildSessionPlan(prog, dayIdx);
      }
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  mainEl.querySelectorAll('[data-action="next-week"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = state.programs.find((p) => p.id === btn.dataset.prog);
      if (!prog) return;
      prog.current_week = Math.min(prog.duration_weeks, prog.current_week + 1);
      saveState(state);
      render();
    });
  });

  mainEl.querySelectorAll('[data-action="prev-week"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = state.programs.find((p) => p.id === btn.dataset.prog);
      if (!prog) return;
      prog.current_week = Math.max(1, prog.current_week - 1);
      saveState(state);
      render();
    });
  });

  mainEl.querySelectorAll('[data-action="edit-prog"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = state.programs.find((p) => p.id === btn.dataset.prog);
      if (prog) openBuilder(prog);
    });
  });

  mainEl.querySelectorAll('[data-action="export-yaml"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = state.programs.find((p) => p.id === btn.dataset.prog);
      if (!prog) return;
      const slug = prog.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workout';
      downloadFile(`${slug}.yaml`, programToYAML(prog), 'text/yaml;charset=utf-8');
      showToast(`Exported ${slug}.yaml`);
    });
  });

  mainEl.querySelectorAll('[data-action="delete-prog"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = state.programs.find((p) => p.id === btn.dataset.prog);
      if (!prog) return;
      state.programs = state.programs.filter((p) => p.id !== prog.id);
      saveState(state);
      showToast(`Removed "${prog.name}"`);
      render();
    });
  });
}

function createEmptyExercise(defaults) {
  return {
    name: '',
    sets: 3,
    reps: 8,
    starting_weight: 45,
    assisted: false,
    collapsed: false,
    rest_seconds: defaults?.rest_seconds ?? 120,
    progression: parseDeltaSpec(defaults?.progression ?? 5),
    failure_reset: parseDeltaSpec(defaults?.failure_reset ?? '10%')
  };
}

function openBuilder(existingProgram = null) {
  if (existingProgram) {
    builderDraft = {
      editingId: existingProgram.id,
      name: existingProgram.name,
      duration_weeks: existingProgram.duration_weeks,
      rounding_lbs: existingProgram.rounding_lbs,
      defaults: {
        progression: parseDeltaSpec(existingProgram.defaults?.progression ?? '2.5%'),
        failure_reset: parseDeltaSpec(existingProgram.defaults?.failure_reset ?? '10%'),
        rest_seconds: Number(existingProgram.defaults?.rest_seconds ?? 120)
      },
      deload: {
        every_weeks: Number(existingProgram.deload?.every_weeks ?? 4),
        weight_percent: Number(existingProgram.deload?.weight_percent ?? 60),
        sets_multiplier: Number(existingProgram.deload?.sets_multiplier ?? 0.67)
      },
      days: existingProgram.days.map((d) => ({
        name: d.name,
        collapsed: false,
        exercises: d.exercises.map((ex) => ({
          id: ex.id,
          name: ex.name,
          sets: ex.sets,
          reps: ex.reps,
          starting_weight: ex.current_weight ?? ex.starting_weight,
          assisted: Boolean(ex.assisted),
          collapsed: false,
          rest_seconds: ex.rest_seconds,
          progression: parseDeltaSpec(ex.progression ?? existingProgram.defaults?.progression),
          failure_reset: parseDeltaSpec(ex.failure_reset ?? existingProgram.defaults?.failure_reset)
        }))
      }))
    };
  } else {
    const defaults = {
      progression: { type: 'static', value: 5 },
      failure_reset: { type: 'percent', value: 10 },
      rest_seconds: 120
    };
    builderDraft = {
      editingId: null,
      name: '',
      duration_weeks: 12,
      rounding_lbs: 2.5,
      defaults,
      deload: {
        every_weeks: 4,
        weight_percent: 60,
        sets_multiplier: 0.67
      },
      days: [
        {
          name: 'Day 1',
          collapsed: false,
          exercises: [createEmptyExercise(defaults)]
        }
      ]
    };
  }
  activeSession = null;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function deltaObjToConfig(obj) {
  if (obj.type === 'percent') return `${obj.value}%`;
  if (obj.type === 'reps') return `${Math.max(1, Math.round(obj.value))} ${Math.round(obj.value) === 1 ? 'rep' : 'reps'}`;
  return Number(obj.value);
}

function deltaUnitLabel(type) {
  if (type === 'percent') return '%';
  if (type === 'reps') return 'reps';
  return 'lbs';
}

function nextDeltaUnit(type) {
  if (type === 'static') return 'percent';
  if (type === 'percent') return 'reps';
  return 'static';
}

function renderBuilder() {
  const d = builderDraft;
  const isEditing = Boolean(d.editingId);

  const daysHtml = d.days
    .map((day, dIdx) => {
      const exHtml = day.collapsed
        ? ''
        : day.exercises
            .map(
              (ex, eIdx) => `
          <div class="builder-ex-card">
            <div class="builder-ex-head">
              <button class="collapse-btn" type="button" data-b="toggle-ex" data-d="${dIdx}" data-e="${eIdx}"
                      aria-label="${ex.collapsed ? 'Expand' : 'Collapse'} exercise" title="${ex.collapsed ? 'Expand' : 'Collapse'}">
                ${ex.collapsed ? '▸' : '▾'}
              </button>
              <input class="text-input" type="text" placeholder="Exercise name (e.g. Bench Press)"
                     value="${escapeHtml(ex.name)}"
                     data-b="ex-field" data-d="${dIdx}" data-e="${eIdx}" data-f="name" />
              ${
                ex.collapsed
                  ? `<span class="collapsed-summary">${ex.sets}×${ex.reps} @ ${ex.starting_weight} lbs</span>`
                  : ''
              }
              <div class="mini-action-group">
                ${eIdx > 0 ? `<button class="mini-btn" type="button" data-b="move-ex" data-dir="-1" data-d="${dIdx}" data-e="${eIdx}" title="Move up">↑</button>` : ''}
                ${eIdx < day.exercises.length - 1 ? `<button class="mini-btn" type="button" data-b="move-ex" data-dir="1" data-d="${dIdx}" data-e="${eIdx}" title="Move down">↓</button>` : ''}
                <button class="mini-btn" type="button" data-b="dup-ex" data-d="${dIdx}" data-e="${eIdx}" title="Duplicate exercise">⧉</button>
                ${day.exercises.length > 1 ? `<button class="mini-btn danger" type="button" data-b="rm-ex" data-d="${dIdx}" data-e="${eIdx}" title="Remove exercise">✕</button>` : ''}
              </div>
            </div>
            ${
              ex.collapsed
                ? ''
                : `
            <div class="form-grid-3">
              <div class="field">
                <label>Sets</label>
                <input class="text-input" type="number" min="1" value="${ex.sets}"
                       data-b="ex-num" data-d="${dIdx}" data-e="${eIdx}" data-f="sets" />
              </div>
              <div class="field">
                <label>Reps</label>
                <input class="text-input" type="number" min="1" value="${ex.reps}"
                       data-b="ex-num" data-d="${dIdx}" data-e="${eIdx}" data-f="reps" />
              </div>
              <div class="field">
                <label>${isEditing ? 'Weight (lbs)' : 'Start (lbs)'}</label>
                <div class="weight-with-plate">
                  <input class="text-input" type="number" step="0.5" min="0" value="${ex.starting_weight}"
                         data-b="ex-num" data-d="${dIdx}" data-e="${eIdx}" data-f="starting_weight" />
                  <button class="plate-trigger-btn" type="button" data-b="ex-plate" data-d="${dIdx}" data-e="${eIdx}" title="Plate calculator">🏋</button>
                </div>
              </div>
            </div>
            <div class="form-grid-3">
              <div class="field">
                <label>Rest (s)</label>
                <input class="text-input" type="number" min="0" step="15" value="${ex.rest_seconds}"
                       data-b="ex-num" data-d="${dIdx}" data-e="${eIdx}" data-f="rest_seconds" />
              </div>
              <div class="field">
                <label>+ Progress</label>
                <div class="delta-input-group">
                  <input class="text-input" type="number" step="0.5" min="0" value="${ex.progression.value}"
                         data-b="ex-delta-val" data-d="${dIdx}" data-e="${eIdx}" data-f="progression" />
                  <button class="delta-unit-btn" type="button"
                          data-b="ex-delta-unit" data-d="${dIdx}" data-e="${eIdx}" data-f="progression">
                    ${deltaUnitLabel(ex.progression.type)}
                  </button>
                </div>
              </div>
              <div class="field">
                <label>- Reset</label>
                <div class="delta-input-group">
                  <input class="text-input" type="number" step="0.5" min="0" value="${ex.failure_reset.value}"
                         data-b="ex-delta-val" data-d="${dIdx}" data-e="${eIdx}" data-f="failure_reset" />
                  <button class="delta-unit-btn" type="button"
                          data-b="ex-delta-unit" data-d="${dIdx}" data-e="${eIdx}" data-f="failure_reset">
                    ${deltaUnitLabel(ex.failure_reset.type)}
                  </button>
                </div>
              </div>
            </div>
            <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.78rem; color:var(--text-muted); cursor:pointer;">
              <input type="checkbox" ${ex.assisted ? 'checked' : ''} data-b="ex-assisted" data-d="${dIdx}" data-e="${eIdx}" />
              Assisted exercise (less weight = harder)
            </label>
            `
            }
          </div>
        `
            )
            .join('');

      return `
        <section class="builder-day-card">
          <div class="builder-day-head">
            <button class="collapse-btn" type="button" data-b="toggle-day" data-d="${dIdx}"
                    aria-label="${day.collapsed ? 'Expand' : 'Collapse'} day" title="${day.collapsed ? 'Expand' : 'Collapse'}">
              ${day.collapsed ? '▸' : '▾'}
            </button>
            <input class="text-input" type="text" placeholder="Day name (e.g. Upper A)"
                   value="${escapeHtml(day.name)}"
                   data-b="day-name" data-d="${dIdx}" />
            ${
              day.collapsed
                ? `<span class="collapsed-summary">${day.exercises.length} ${day.exercises.length === 1 ? 'exercise' : 'exercises'}</span>`
                : ''
            }
            <div class="mini-action-group">
              ${dIdx > 0 ? `<button class="mini-btn" type="button" data-b="move-day" data-dir="-1" data-d="${dIdx}" title="Move day up">↑</button>` : ''}
              ${dIdx < d.days.length - 1 ? `<button class="mini-btn" type="button" data-b="move-day" data-dir="1" data-d="${dIdx}" title="Move day down">↓</button>` : ''}
              <button class="mini-btn" type="button" data-b="dup-day" data-d="${dIdx}" title="Duplicate day">⧉</button>
              ${d.days.length > 1 ? `<button class="mini-btn danger" type="button" data-b="rm-day" data-d="${dIdx}" title="Remove day">✕</button>` : ''}
            </div>
          </div>
          ${exHtml}
          ${
            day.collapsed
              ? ''
              : `<button class="btn btn-secondary btn-sm" type="button" data-b="add-ex" data-d="${dIdx}">+ Add Exercise</button>`
          }
        </section>
      `;
    })
    .join('');

  mainEl.innerHTML = `
    <div class="workout-topbar">
      <div>
        <h2 class="workout-title">${isEditing ? 'Edit Program' : 'New Workout Program'}</h2>
        <p class="workout-sub">Build visually — exportable to YAML anytime</p>
      </div>
      <button id="btn-builder-cancel" class="btn btn-ghost btn-sm">Cancel</button>
    </div>

    <section class="card" style="display:flex; flex-direction:column; gap:12px;">
      <div class="field">
        <label>Program Name</label>
        <input id="b-name" class="text-input" type="text" placeholder="e.g. Push / Pull / Legs" value="${escapeHtml(d.name)}" />
      </div>

      <div class="form-grid-3">
        <div class="field">
          <label>Length (weeks)</label>
          <input id="b-weeks" class="text-input" type="number" min="1" max="52" value="${d.duration_weeks}" />
        </div>
        <div class="field">
          <label>Plate Rounding</label>
          <select id="b-rounding" class="select-input">
            <option value="2.5" ${Number(d.rounding_lbs) === 2.5 ? 'selected' : ''}>2.5 lbs</option>
            <option value="5" ${Number(d.rounding_lbs) === 5 ? 'selected' : ''}>5 lbs</option>
          </select>
        </div>
        <div class="field">
          <label>Default Rest (s)</label>
          <input id="b-rest" class="text-input" type="number" min="0" step="15" value="${d.defaults.rest_seconds}" />
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label>Deload Every (weeks, 0=off)</label>
          <input id="b-deload-weeks" class="text-input" type="number" min="0" max="16" value="${d.deload.every_weeks}" />
        </div>
        <div class="field">
          <label>Deload Weight (%)</label>
          <input id="b-deload-pct" class="text-input" type="number" min="20" max="100" step="5" value="${d.deload.weight_percent}" />
        </div>
      </div>
    </section>

    ${daysHtml}

    <button id="btn-builder-add-day" class="btn btn-secondary" type="button">+ Add Workout Day</button>

    <div id="builder-error" class="error-box hidden"></div>

    <div class="card" style="display:flex; justify-content:space-between; align-items:center; gap:10px;">
      <button id="btn-builder-cancel-bottom" class="btn btn-ghost">Cancel</button>
      <button id="btn-builder-save" class="btn btn-primary">${isEditing ? 'Save Changes' : 'Create Program'}</button>
    </div>
  `;

  const closeBuilder = () => {
    builderDraft = null;
    render();
  };

  document.getElementById('btn-builder-cancel').addEventListener('click', closeBuilder);
  document.getElementById('btn-builder-cancel-bottom').addEventListener('click', closeBuilder);

  document.getElementById('b-name').addEventListener('input', (e) => {
    builderDraft.name = e.target.value;
  });
  document.getElementById('b-weeks').addEventListener('change', (e) => {
    builderDraft.duration_weeks = Math.max(1, Number(e.target.value) || 12);
  });
  document.getElementById('b-rounding').addEventListener('change', (e) => {
    builderDraft.rounding_lbs = Number(e.target.value) || 2.5;
  });
  document.getElementById('b-rest').addEventListener('change', (e) => {
    builderDraft.defaults.rest_seconds = Math.max(0, Number(e.target.value) || 120);
  });
  document.getElementById('b-deload-weeks').addEventListener('change', (e) => {
    builderDraft.deload.every_weeks = Math.max(0, Number(e.target.value) || 0);
  });
  document.getElementById('b-deload-pct').addEventListener('change', (e) => {
    builderDraft.deload.weight_percent = Math.max(20, Math.min(100, Number(e.target.value) || 60));
  });

  mainEl.querySelectorAll('[data-b="toggle-day"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const day = builderDraft.days[Number(btn.dataset.d)];
      day.collapsed = !day.collapsed;
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="toggle-ex"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = builderDraft.days[Number(btn.dataset.d)].exercises[Number(btn.dataset.e)];
      ex.collapsed = !ex.collapsed;
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="day-name"]').forEach((inp) => {
    inp.addEventListener('input', () => {
      builderDraft.days[Number(inp.dataset.d)].name = inp.value;
    });
  });

  mainEl.querySelectorAll('[data-b="move-day"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.d);
      const j = i + Number(btn.dataset.dir);
      if (j < 0 || j >= builderDraft.days.length) return;
      [builderDraft.days[i], builderDraft.days[j]] = [builderDraft.days[j], builderDraft.days[i]];
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="dup-day"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.d);
      const copy = structuredClone(builderDraft.days[i]);
      copy.name = `${copy.name} (Copy)`;
      builderDraft.days.splice(i + 1, 0, copy);
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="move-ex"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const list = builderDraft.days[Number(btn.dataset.d)].exercises;
      const i = Number(btn.dataset.e);
      const j = i + Number(btn.dataset.dir);
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="dup-ex"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const list = builderDraft.days[Number(btn.dataset.d)].exercises;
      const i = Number(btn.dataset.e);
      const copy = structuredClone(list[i]);
      copy.collapsed = false;
      list.splice(i + 1, 0, copy);
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="ex-plate"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = builderDraft.days[Number(btn.dataset.d)].exercises[Number(btn.dataset.e)];
      openPlateCalculator(ex.starting_weight, (newWeight) => {
        ex.starting_weight = newWeight;
        renderBuilder();
      });
    });
  });

  mainEl.querySelectorAll('[data-b="rm-day"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      builderDraft.days.splice(Number(btn.dataset.d), 1);
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="add-ex"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      builderDraft.days[Number(btn.dataset.d)].exercises.push(
        createEmptyExercise(builderDraft.defaults)
      );
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="rm-ex"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      builderDraft.days[Number(btn.dataset.d)].exercises.splice(Number(btn.dataset.e), 1);
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="ex-field"]').forEach((inp) => {
    inp.addEventListener('input', () => {
      builderDraft.days[Number(inp.dataset.d)].exercises[Number(inp.dataset.e)][inp.dataset.f] =
        inp.value;
    });
  });

  mainEl.querySelectorAll('[data-b="ex-num"]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const val = Number(inp.value);
      if (!Number.isNaN(val)) {
        builderDraft.days[Number(inp.dataset.d)].exercises[Number(inp.dataset.e)][inp.dataset.f] =
          val;
      }
    });
  });

  mainEl.querySelectorAll('[data-b="ex-delta-val"]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const val = Math.max(0, Number(inp.value) || 0);
      builderDraft.days[Number(inp.dataset.d)].exercises[Number(inp.dataset.e)][
        inp.dataset.f
      ].value = val;
    });
  });

  mainEl.querySelectorAll('[data-b="ex-delta-unit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const obj =
        builderDraft.days[Number(btn.dataset.d)].exercises[Number(btn.dataset.e)][btn.dataset.f];
      obj.type = nextDeltaUnit(obj.type);
      if (obj.type === 'reps') {
        obj.value = Math.max(1, Math.round(obj.value) || 1);
      }
      renderBuilder();
    });
  });

  mainEl.querySelectorAll('[data-b="ex-assisted"]').forEach((chk) => {
    chk.addEventListener('change', () => {
      builderDraft.days[Number(chk.dataset.d)].exercises[Number(chk.dataset.e)].assisted =
        chk.checked;
    });
  });

  document.getElementById('btn-builder-add-day').addEventListener('click', () => {
    builderDraft.days.push({
      name: `Day ${builderDraft.days.length + 1}`,
      collapsed: false,
      exercises: [createEmptyExercise(builderDraft.defaults)]
    });
    renderBuilder();
  });

  document.getElementById('btn-builder-save').addEventListener('click', () => {
    const errEl = document.getElementById('builder-error');
    try {
      const rawObj = {
        name: builderDraft.name.trim(),
        units: 'lbs',
        duration_weeks: builderDraft.duration_weeks,
        rounding_lbs: builderDraft.rounding_lbs,
        defaults: {
          progression: deltaObjToConfig(builderDraft.defaults.progression),
          failure_reset: deltaObjToConfig(builderDraft.defaults.failure_reset),
          rest_seconds: builderDraft.defaults.rest_seconds
        },
        deload: builderDraft.deload,
        days: builderDraft.days.map((day, idx) => ({
          name: day.name.trim() || `Day ${idx + 1}`,
          exercises: day.exercises.map((ex) => ({
            name: ex.name.trim(),
            sets: ex.sets,
            reps: ex.reps,
            starting_weight: ex.starting_weight,
            assisted: Boolean(ex.assisted),
            rest_seconds: ex.rest_seconds,
            progression: deltaObjToConfig(ex.progression),
            failure_reset: deltaObjToConfig(ex.failure_reset)
          }))
        }))
      };

      const normalized = validateAndNormalizeProgram(rawObj);

      if (builderDraft.editingId) {
        const idx = state.programs.findIndex((p) => p.id === builderDraft.editingId);
        if (idx !== -1) {
          const prev = state.programs[idx];
          normalized.id = prev.id;
          normalized.current_week = Math.min(prev.current_week, normalized.duration_weeks);
          normalized.next_day_index = Math.min(prev.next_day_index, normalized.days.length - 1);
          normalized.completed_sessions = prev.completed_sessions || 0;
          normalized.created_at = prev.created_at;
          state.programs[idx] = normalized;
        }
        showToast(`Saved "${normalized.name}"!`);
      } else {
        state.programs.push(normalized);
        showToast(`Created "${normalized.name}"!`);
      }

      saveState(state);
      builderDraft = null;
      currentTab = 'programs';
      render();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });
}

function renderActiveWorkout() {
  const s = activeSession;
  const deloadHtml = s.isDeload
    ? `
      <div class="deload-banner">
        <div class="deload-banner-icon">⚡</div>
        <div>
          <h3>DELOAD WEEK (Week ${s.week})</h3>
          <p>Weights are automatically scaled to <strong>${s.deloadPercent}%</strong> of your working weights (rounded to ${s.roundingLbs} lbs) with reduced volume. Your working weights will stay preserved for next week.</p>
        </div>
      </div>
    `
    : '';

  const totalUnlogged = s.exercises.reduce(
    (acc, ex) => acc + ex.loggedSets.filter((st) => st.status === 'pending').length,
    0
  );

  const exercisesHtml = s.exercises
    .map((ex, exIdx) => {
      const unloggedCount = ex.loggedSets.filter((st) => st.status === 'pending').length;
      const statusPill =
        unloggedCount > 0
          ? `<span class="unlogged-badge" title="${unloggedCount} unlogged set(s)">● ${unloggedCount} unlogged</span>`
          : `<span class="logged-done-badge">✓ Done</span>`;

      const setsHtml = ex.loggedSets
        .map((set, setIdx) => {
          return `
            <div class="set-row status-${set.status}">
              <span class="set-num">Set ${set.setNumber}</span>
              <div class="set-input-wrap">
                <label>Weight (lbs)</label>
                <div class="weight-with-plate">
                  <input class="set-input" type="number" step="0.5" value="${set.actualWeight}"
                         data-ex="${exIdx}" data-set="${setIdx}" data-field="actualWeight" />
                  <button class="plate-trigger-btn" type="button" data-action="set-plate" data-ex="${exIdx}" data-set="${setIdx}" title="Plate calculator">🏋</button>
                </div>
              </div>
              <div class="set-input-wrap">
                <label>Reps</label>
                <input class="set-input" type="number" step="1" value="${set.actualReps}"
                       data-ex="${exIdx}" data-set="${setIdx}" data-field="actualReps" />
              </div>
              <div class="set-actions">
                <button class="set-icon-btn pass-btn ${set.status === 'pass' ? 'active' : ''}"
                        data-action="set-status" data-status="pass" data-ex="${exIdx}" data-set="${setIdx}"
                        aria-label="Mark set ${set.setNumber} passed" title="Pass">✓</button>
                <button class="set-icon-btn fail-btn ${set.status === 'fail' ? 'active' : ''}"
                        data-action="set-status" data-status="fail" data-ex="${exIdx}" data-set="${setIdx}"
                        aria-label="Mark set ${set.setNumber} failed" title="Fail">✕</button>
              </div>
            </div>
          `;
        })
        .join('');

      const progSpec = parseDeltaSpec(ex.progression);
      const resetSpec = parseDeltaSpec(ex.failure_reset);
      const progSign = ex.assisted && progSpec.type !== 'reps' ? '-' : '+';
      const resetSign = ex.assisted && resetSpec.type !== 'reps' ? '+' : '-';

      return `
        <section class="card exercise-card">
          <div class="exercise-head">
            <div>
              <h3 class="exercise-name">${escapeHtml(ex.name)}${ex.assisted ? ' <span class="badge">Assisted</span>' : ''}${statusPill}</h3>
              <p class="exercise-sub">
                ${ex.targetSets} × ${ex.reps} • Rest ${ex.rest_seconds}s •
                ${progSign}${formatDeltaSpec(ex.progression)} / ${resetSign}${formatDeltaSpec(ex.failure_reset)}
              </p>
            </div>
            <div class="exercise-head-right">
              <button class="timer-trigger-btn" data-action="start-timer" data-seconds="${ex.rest_seconds}"
                      title="Start ${ex.rest_seconds}s rest timer" aria-label="Start ${ex.rest_seconds} second rest timer">⏱</button>
              <div class="target-weight-pill">
                <span class="target-weight-val">${ex.targetWeight} lbs</span>
                <span class="target-weight-lbl">${s.isDeload ? `Working: ${ex.workingWeight}` : 'Target'}</span>
              </div>
            </div>
          </div>
          <div class="sets-list">${setsHtml}</div>
        </section>
      `;
    })
    .join('');

  mainEl.innerHTML = `
    <div class="workout-topbar">
      <div>
        <h2 class="workout-title">${escapeHtml(s.dayName)}</h2>
        <p class="workout-sub">${escapeHtml(s.programName)} • Week ${s.week} of ${s.durationWeeks}</p>
      </div>
      <div style="display:flex; gap:8px; align-items:center;">
        <button id="btn-topbar-timer" class="timer-trigger-btn" title="Start rest timer (2:00)" aria-label="Start rest timer">⏱</button>
        <button id="btn-cancel-workout" class="btn btn-ghost btn-sm">Exit</button>
      </div>
    </div>

    ${deloadHtml}
    ${exercisesHtml}

    <div class="card" style="display:flex; justify-content:space-between; align-items:center; gap:12px;">
      <span style="font-size:0.84rem; color:var(--text-muted);">
        ${
          totalUnlogged > 0
            ? `<span class="unlogged-badge" style="margin-left:0; margin-right:6px;">● ${totalUnlogged} unlogged</span> Finish when ready to update next week's weights.`
            : `<span class="logged-done-badge" style="margin-left:0; margin-right:6px;">✓ All sets logged</span> Ready to save workout.`
        }
      </span>
      <button id="btn-finish-workout" class="btn btn-primary">Finish Workout</button>
    </div>
  `;

  document.getElementById('btn-topbar-timer').addEventListener('click', () => {
    startRestTimer(s.exercises[0]?.rest_seconds || 120);
  });

  document.getElementById('btn-cancel-workout').addEventListener('click', () => {
    persistActiveSessionIfStarted();
    activeSession = null;
    render();
  });

  mainEl.querySelectorAll('[data-action="start-timer"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      startRestTimer(Number(btn.dataset.seconds) || 120);
    });
  });

  mainEl.querySelectorAll('.set-input').forEach((inp) => {
    inp.addEventListener('change', () => {
      const exIdx = Number(inp.dataset.ex);
      const setIdx = Number(inp.dataset.set);
      const field = inp.dataset.field;
      const val = Number(inp.value);
      if (!Number.isNaN(val)) {
        activeSession.exercises[exIdx].loggedSets[setIdx][field] = val;
        persistActiveSessionIfStarted();
      }
    });
  });

  mainEl.querySelectorAll('[data-action="set-plate"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const exIdx = Number(btn.dataset.ex);
      const setIdx = Number(btn.dataset.set);
      const set = activeSession.exercises[exIdx].loggedSets[setIdx];
      openPlateCalculator(set.actualWeight, (newWeight) => {
        set.actualWeight = newWeight;
        persistActiveSessionIfStarted();
        renderActiveWorkout();
      });
    });
  });

  mainEl.querySelectorAll('[data-action="set-status"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const exIdx = Number(btn.dataset.ex);
      const setIdx = Number(btn.dataset.set);
      const targetStatus = btn.dataset.status;
      const ex = activeSession.exercises[exIdx];
      const set = ex.loggedSets[setIdx];

      if (set.status === targetStatus) {
        set.status = 'pending';
      } else {
        set.status = targetStatus;
        startRestTimer(ex.rest_seconds);
      }
      persistActiveSessionIfStarted();
      renderActiveWorkout();
    });
  });

  document.getElementById('btn-finish-workout').addEventListener('click', finishActiveWorkout);
}

function finishActiveWorkout() {
  const s = activeSession;
  const prog = state.programs.find((p) => p.id === s.programId);
  if (!prog) return;

  const day = prog.days[s.dayIndex];
  const updates = [];

  // Update working weights for non-deload sessions
  if (!s.isDeload) {
    s.exercises.forEach((ex, idx) => {
      const logged = ex.loggedSets.filter((st) => st.status !== 'pending');
      if (logged.length === 0) return;

      const anyFailed = logged.some((st) => st.status === 'fail');
      const allPassed = !anyFailed && logged.length === ex.loggedSets.length;

      if (allPassed || anyFailed) {
        const { nextWeight, nextReps } = computeNextTargets(day.exercises[idx], allPassed, prog);
        if (nextWeight !== day.exercises[idx].current_weight || nextReps !== day.exercises[idx].reps) {
          updates.push(ex.name);
        }
        day.exercises[idx].current_weight = nextWeight;
        day.exercises[idx].reps = nextReps;
      }
    });
  }

  // Advance day & week pointer
  prog.completed_sessions = (prog.completed_sessions || 0) + 1;
  if (s.dayIndex + 1 >= prog.days.length) {
    prog.next_day_index = 0;
    if (prog.current_week < prog.duration_weeks) {
      prog.current_week += 1;
    }
  } else {
    prog.next_day_index = s.dayIndex + 1;
  }

  // Save session log
  state.sessions.unshift({
    id: `sess_${Date.now()}`,
    completedAt: new Date().toISOString(),
    programId: s.programId,
    programName: s.programName,
    week: s.week,
    isDeload: s.isDeload,
    dayName: s.dayName,
    exercises: s.exercises
  });

  // Clear any in-progress draft for this program
  delete state.inProgress[s.programId];

  saveState(state);
  stopRestTimer();
  activeSession = null;
  const updateWord = updates.length === 1 ? 'exercise' : 'exercises';
  showToast(s.isDeload ? 'Deload session logged!' : `Workout saved! ${updates.length} ${updateWord} updated.`);
  render();
}

function buildLineChartSVG(points, unit = 'lbs', color = '#10b981') {
  const W = 560;
  const H = 190;
  const padL = 44;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = points.map((p) => p.value);
  let minV = Math.min(...vals);
  let maxV = Math.max(...vals);
  if (minV === maxV) {
    minV = Math.max(0, minV - 10);
    maxV = maxV + 10;
  } else {
    const margin = (maxV - minV) * 0.12;
    minV = Math.max(0, minV - margin);
    maxV = maxV + margin;
  }

  const xAt = (i) =>
    points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  const yAt = (v) => padT + plotH - ((v - minV) / (maxV - minV)) * plotH;

  const pathD = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(p.value).toFixed(1)}`)
    .join(' ');

  const gridTicks = [minV, (minV + maxV) / 2, maxV];
  const gridHtml = gridTicks
    .map((t) => {
      const y = yAt(t).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#253146" stroke-dasharray="3 3" />
        <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" fill="#94a3b8" font-size="11">${Math.round(t)}</text>
      `;
    })
    .join('');

  const dotsHtml = points
    .map((p, i) => {
      const x = xAt(i).toFixed(1);
      const y = yAt(p.value).toFixed(1);
      const fill = p.isDeload ? '#f59e0b' : color;
      return `
        <circle cx="${x}" cy="${y}" r="5" fill="${fill}" stroke="#0b0f17" stroke-width="2">
          <title>${escapeHtml(p.label)}: ${p.value} ${unit}${p.isDeload ? ' (Deload)' : ''}</title>
        </circle>
        <text x="${x}" y="${H - 8}" text-anchor="middle" fill="#94a3b8" font-size="10">${escapeHtml(p.label)}</text>
      `;
    })
    .join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Progression chart">
      ${gridHtml}
      ${points.length > 1 ? `<path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />` : ''}
      ${dotsHtml}
    </svg>
  `;
}

function renderProgress() {
  if (state.sessions.length === 0) {
    mainEl.innerHTML = `
      <div class="card empty-state">
        <h2>No progression data yet</h2>
        <p>Complete at least one workout to see weight progression and volume charts here.</p>
      </div>
    `;
    return;
  }

  // Chronological sessions
  const chronoSessions = [...state.sessions].reverse();
  const programNames = [...new Set(chronoSessions.map((s) => s.programName))];

  const filteredSessions =
    progressFilterProgram === 'all'
      ? chronoSessions
      : chronoSessions.filter((s) => s.programName === progressFilterProgram);

  const exerciseNames = [
    ...new Set(filteredSessions.flatMap((s) => s.exercises.map((ex) => ex.name)))
  ];

  if (!exerciseNames.includes(progressFilterExercise)) {
    progressFilterExercise = exerciseNames[0] || '';
  }

  const weightPoints = [];
  const volumePoints = [];
  let totalPass = 0;
  let totalLogged = 0;

  filteredSessions.forEach((s) => {
    const ex = s.exercises.find((e) => e.name === progressFilterExercise);
    if (!ex) return;
    const logged = ex.loggedSets.filter((st) => st.status !== 'pending');
    if (logged.length === 0) return;

    const maxW = Math.max(...logged.map((st) => Number(st.actualWeight) || 0));
    const vol = logged.reduce(
      (acc, st) => acc + (Number(st.actualWeight) || 0) * (Number(st.actualReps) || 0),
      0
    );
    const label = `W${s.week}`;
    weightPoints.push({ label, value: maxW, isDeload: s.isDeload });
    volumePoints.push({ label, value: Math.round(vol), isDeload: s.isDeload });

    totalPass += logged.filter((st) => st.status === 'pass').length;
    totalLogged += logged.length;
  });

  const peakWeight = weightPoints.length ? Math.max(...weightPoints.map((p) => p.value)) : 0;
  const totalVol = volumePoints.reduce((acc, p) => acc + p.value, 0);
  const passRate = totalLogged ? Math.round((totalPass / totalLogged) * 100) : 0;

  mainEl.innerHTML = `
    <section class="card">
      <h2 style="margin:0; font-size:1.05rem;">Progression</h2>
      <div class="filter-row">
        <select id="prog-filter-select" class="select-input" aria-label="Filter by program">
          <option value="all">All Programs</option>
          ${programNames
            .map(
              (n) =>
                `<option value="${escapeHtml(n)}" ${progressFilterProgram === n ? 'selected' : ''}>${escapeHtml(n)}</option>`
            )
            .join('')}
        </select>
        <select id="ex-filter-select" class="select-input" aria-label="Filter by exercise">
          ${exerciseNames
            .map(
              (n) =>
                `<option value="${escapeHtml(n)}" ${progressFilterExercise === n ? 'selected' : ''}>${escapeHtml(n)}</option>`
            )
            .join('')}
        </select>
      </div>
    </section>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Peak Weight</div>
        <div class="kpi-val" style="color:#6ee7b7;">${peakWeight} lbs</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Volume</div>
        <div class="kpi-val">${totalVol.toLocaleString()} lbs</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Pass Rate</div>
        <div class="kpi-val">${passRate}%</div>
      </div>
    </div>

    ${
      weightPoints.length === 0
        ? `<div class="card empty-state"><p style="margin:0;">No logged sets for "${escapeHtml(progressFilterExercise)}" yet.</p></div>`
        : `
          <section class="card">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <h3 style="margin:0; font-size:0.95rem;">Weight Progression (lbs)</h3>
              <span style="font-size:0.72rem; color:var(--text-muted);">🟢 Working • 🟡 Deload</span>
            </div>
            <div class="chart-wrap">${buildLineChartSVG(weightPoints, 'lbs', '#10b981')}</div>
          </section>

          <section class="card">
            <h3 style="margin:0; font-size:0.95rem;">Session Volume (Weight × Reps)</h3>
            <div class="chart-wrap">${buildLineChartSVG(volumePoints, 'lbs', '#38bdf8')}</div>
          </section>
        `
    }
  `;

  document.getElementById('prog-filter-select').addEventListener('change', (e) => {
    progressFilterProgram = e.target.value;
    renderProgress();
  });

  document.getElementById('ex-filter-select').addEventListener('change', (e) => {
    progressFilterExercise = e.target.value;
    renderProgress();
  });
}

function renderHistory() {
  const totalSets = state.sessions.reduce(
    (acc, s) => acc + s.exercises.reduce((a2, ex) => a2 + ex.loggedSets.filter((st) => st.status !== 'pending').length, 0),
    0
  );

  const sessionsHtml =
    state.sessions.length === 0
      ? `<div class="card empty-state"><h2>No completed workouts yet</h2><p>Finish a workout session to log sets and export tidy CSV data for analysis.</p></div>`
      : state.sessions
          .map((s) => {
            const dt = new Date(s.completedAt).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit'
            });
            const exSummary = s.exercises
              .map((ex) => {
                const passed = ex.loggedSets.filter((st) => st.status === 'pass').length;
                const failed = ex.loggedSets.filter((st) => st.status === 'fail').length;
                return `<div><strong>${escapeHtml(ex.name)}</strong> — ${ex.targetWeight} lbs (${passed} pass${failed ? `, ${failed} fail` : ''})</div>`;
              })
              .join('');

            return `
              <section class="card session-item">
                <div class="session-head">
                  <div>
                    <strong>${escapeHtml(s.programName)} — ${escapeHtml(s.dayName)}</strong>
                    <div style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">${dt}</div>
                  </div>
                  <div style="display:flex; gap:6px;">
                    <span class="badge">Week ${s.week}</span>
                    ${s.isDeload ? '<span class="badge badge-deload">Deload</span>' : ''}
                  </div>
                </div>
                <div class="session-exercises">${exSummary}</div>
              </section>
            `;
          })
          .join('');

  mainEl.innerHTML = `
    <section class="card">
      <h2 style="margin:0 0 4px; font-size:1.05rem;">Data &amp; Export</h2>
      <p style="margin:0; font-size:0.84rem; color:var(--text-muted);">
        ${state.sessions.length} ${state.sessions.length === 1 ? 'session' : 'sessions'} • ${totalSets} logged ${totalSets === 1 ? 'set' : 'sets'} across ${state.programs.length} active ${state.programs.length === 1 ? 'program' : 'programs'}.
      </p>
      <div class="export-grid">
        <button id="btn-export-csv" class="btn btn-primary btn-sm">Export Tidy CSV</button>
        <button id="btn-export-json" class="btn btn-secondary btn-sm">Export JSON Backup</button>
        <label class="btn btn-ghost btn-sm" for="json-import-input" style="cursor:pointer;">
          Restore JSON
          <input type="file" id="json-import-input" accept=".json" style="display:none;" />
        </label>
      </div>
    </section>

    ${sessionsHtml}
  `;

  document.getElementById('btn-export-csv').addEventListener('click', () => {
    const csv = exportTidyCSV(state.sessions);
    downloadFile(`yamlog-sets-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
    showToast('Tidy CSV exported!');
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const json = exportStateJSON(state);
    downloadFile(`yamlog-backup-${new Date().toISOString().slice(0, 10)}.json`, json, 'application/json');
    showToast('JSON backup exported!');
  });

  document.getElementById('json-import-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      state = importStateJSON(text);
      saveState(state);
      showToast('Backup restored!');
      render();
    } catch (err) {
      showToast(`Restore failed: ${err.message}`);
    }
  });
}

// Modal & global event listeners
function openImportModal() {
  importError.classList.add('hidden');
  importModal.classList.remove('hidden');
}

function closeImportModal() {
  importModal.classList.add('hidden');
}

document.getElementById('btn-open-builder').addEventListener('click', () => openBuilder(null));
document.getElementById('btn-open-import').addEventListener('click', openImportModal);
document.getElementById('btn-close-import').addEventListener('click', closeImportModal);
document.getElementById('btn-cancel-import').addEventListener('click', closeImportModal);

document.getElementById('btn-sample-ul').addEventListener('click', () => {
  yamlTextarea.value = SAMPLE_UPPER_LOWER;
  importError.classList.add('hidden');
});

document.getElementById('btn-sample-fb').addEventListener('click', () => {
  yamlTextarea.value = SAMPLE_FULL_BODY;
  importError.classList.add('hidden');
});

document.getElementById('btn-download-template').addEventListener('click', () => {
  downloadFile('sample-workout.yaml', SAMPLE_UPPER_LOWER, 'text/yaml;charset=utf-8');
});

yamlFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  yamlTextarea.value = await file.text();
  importError.classList.add('hidden');
});

document.getElementById('btn-confirm-import').addEventListener('click', () => {
  try {
    const raw = parseYAML(yamlTextarea.value);
    const prog = validateAndNormalizeProgram(raw);
    state.programs.push(prog);
    saveState(state);
    closeImportModal();
    yamlTextarea.value = '';
    currentTab = 'programs';
    activeSession = null;
    showToast(`Imported "${prog.name}"!`);
    render();
  } catch (err) {
    importError.textContent = err.message;
    importError.classList.remove('hidden');
  }
});

// Timer controls
document.getElementById('btn-timer-minus').addEventListener('click', () => {
  if (!timerEndTime) return;
  timerEndTime = Math.max(Date.now() + 1000, timerEndTime - 15000);
  state.timer = { endTime: timerEndTime, total: timerTotal };
  saveState(state);
  renderTimer();
});

document.getElementById('btn-timer-plus').addEventListener('click', () => {
  if (!timerEndTime) return;
  timerEndTime += 30000;
  timerTotal = Math.max(timerTotal, getTimerRemaining());
  state.timer = { endTime: timerEndTime, total: timerTotal };
  saveState(state);
  renderTimer();
});

document.getElementById('btn-timer-skip').addEventListener('click', stopRestTimer);

// Bottom navigation
navBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    if (activeSession) {
      persistActiveSessionIfStarted();
      activeSession = null;
    }
    builderDraft = null;
    currentTab = btn.dataset.tab;
    render();
  });
});

// Restore any active rest timer across reloads / app switches
if (state.timer && state.timer.endTime > Date.now()) {
  startRestTimer(state.timer.total || 120, state.timer.endTime);
} else if (state.timer) {
  state.timer = null;
  saveState(state);
}

// Register Service Worker for offline PWA support
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

render();
