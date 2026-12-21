/**
 * Local-first storage for multiple concurrent programs and workout history.
 */

const STORAGE_KEY = 'yamlog_state_v2';

const DEFAULT_STATE = {
  programs: [],
  sessions: [],
  inProgress: {},
  timer: null
};

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      programs: Array.isArray(parsed.programs) ? parsed.programs : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      inProgress: parsed.inProgress && typeof parsed.inProgress === 'object' ? parsed.inProgress : {},
      timer: parsed.timer && typeof parsed.timer === 'object' ? parsed.timer : null
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function exportStateJSON(state) {
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      app: 'YamLog',
      version: 2,
      ...state
    },
    null,
    2
  );
}

export function importStateJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.programs) || !Array.isArray(parsed.sessions)) {
    throw new Error('Invalid YamLog JSON backup file.');
  }
  return {
    programs: parsed.programs,
    sessions: parsed.sessions
  };
}
