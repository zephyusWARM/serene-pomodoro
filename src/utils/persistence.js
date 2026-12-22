export const DEFAULT_SETTINGS = {
  focusDuration: 25, shortBreakDuration: 5, longBreakDuration: 15,
  notificationType: 'chime', ambientSound: 'none', taskName: '',
};

export function normalizeSettings(value) {
  const result = { ...DEFAULT_SETTINGS };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, min, max] of [['focusDuration', 5, 60], ['shortBreakDuration', 1, 15], ['longBreakDuration', 5, 30]]) {
    if (Number.isInteger(value[key]) && value[key] >= min && value[key] <= max) result[key] = value[key];
  }
  if (typeof value.taskName === 'string') result.taskName = value.taskName.slice(0, 30);
  if (['none', 'rain', 'forest', 'cafe'].includes(value.ambientSound)) result.ambientSound = value.ambientSound;
  return result;
}

export function normalizeStats(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([date, count]) =>
    /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isSafeInteger(count) && count >= 0));
}

export function readStats(storage) {
  try { return normalizeStats(JSON.parse(storage.getItem('zen-garden-stats'))); }
  catch { return {}; }
}

export const GUARDIAN_SETTINGS_KEY = 'serene-guardian-settings';
export const INTENTION_HISTORY_KEY = 'serene-intention-history';

export const DEFAULT_GUARDIAN_SETTINGS = {
  circadianEnabled: true,
  fluxWarmthEnabled: true,
  nightColorMode: 'grayscale',
  warmthIntensity: 65,
  alwaysWarmEnabled: false,
  grayscaleWarmthEnabled: false,
  windDownStart: '23:00',
  grayscaleAt: '00:10',
  wakeTime: '06:00',
  lunchGrayscaleEnabled: false,
  lunchStart: '12:10',
  lunchEnd: '13:00',
  smartRestEnabled: true,
  smartRestMode: 'grayscale',
  meetingAutoDetect: true,
  meetingManualMode: false,
  sedentaryRadarEnabled: true,
  sedentaryLimitMinutes: 45,
  oledDimmerPercent: 65,
  ambientVolume: 70,
  ambientBreakSoften: true,
};

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REFLECTION_VALUES = new Set(['fulfilled', 'progressed', 'deferred']);
const NIGHT_COLOR_MODES = new Set(['grayscale', 'soft-desat', 'warm-color']);
const SMART_REST_MODES = new Set(['grayscale', 'warm-dim']);

export function normalizeGuardianSettings(value) {
  const result = { ...DEFAULT_GUARDIAN_SETTINGS };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;

  for (const key of [
    'circadianEnabled',
    'fluxWarmthEnabled',
    'alwaysWarmEnabled',
    'grayscaleWarmthEnabled',
    'lunchGrayscaleEnabled',
    'smartRestEnabled',
    'meetingAutoDetect',
    'meetingManualMode',
    'sedentaryRadarEnabled',
    'ambientBreakSoften',
  ]) {
    if (typeof value[key] === 'boolean') result[key] = value[key];
  }

  if (typeof value.nightColorMode === 'string' && NIGHT_COLOR_MODES.has(value.nightColorMode)) {
    result.nightColorMode = value.nightColorMode;
  }

  if (typeof value.smartRestMode === 'string' && SMART_REST_MODES.has(value.smartRestMode)) {
    result.smartRestMode = value.smartRestMode;
  }

  for (const key of ['windDownStart', 'grayscaleAt', 'wakeTime', 'lunchStart', 'lunchEnd']) {
    if (typeof value[key] === 'string' && TIME_RE.test(value[key])) {
      result[key] = value[key];
    }
  }

  if (
    Number.isInteger(value.sedentaryLimitMinutes) &&
    value.sedentaryLimitMinutes >= 15 &&
    value.sedentaryLimitMinutes <= 120
  ) {
    result.sedentaryLimitMinutes = value.sedentaryLimitMinutes;
  }

  if (
    Number.isInteger(value.oledDimmerPercent) &&
    value.oledDimmerPercent >= 10 &&
    value.oledDimmerPercent <= 92
  ) {
    result.oledDimmerPercent = value.oledDimmerPercent;
  }

  if (
    Number.isInteger(value.warmthIntensity) &&
    value.warmthIntensity >= 10 &&
    value.warmthIntensity <= 100
  ) {
    result.warmthIntensity = value.warmthIntensity;
  }

  if (
    Number.isInteger(value.ambientVolume) &&
    value.ambientVolume >= 10 &&
    value.ambientVolume <= 100
  ) {
    result.ambientVolume = value.ambientVolume;
  }

  return result;
}

export function readGuardianSettings(storage) {
  try {
    return normalizeGuardianSettings(JSON.parse(storage.getItem(GUARDIAN_SETTINGS_KEY)));
  } catch {
    return { ...DEFAULT_GUARDIAN_SETTINGS };
  }
}

export function normalizeIntentionHistory(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result = {};
  for (const [date, entry] of Object.entries(value)) {
    if (!DATE_RE.test(date) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const intention = typeof entry.intention === 'string' ? entry.intention.trim().slice(0, 40) : '';
    const reflection = REFLECTION_VALUES.has(entry.reflection) ? entry.reflection : null;
    const note = typeof entry.note === 'string' ? entry.note.trim().slice(0, 60) : '';
    const updatedAt = Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0 ? entry.updatedAt : 0;
    if (intention || reflection || note) {
      result[date] = { intention, reflection, note, updatedAt };
    }
  }
  return result;
}

export function readIntentionHistory(storage) {
  try {
    return normalizeIntentionHistory(JSON.parse(storage.getItem(INTENTION_HISTORY_KEY)));
  } catch {
    return {};
  }
}

export function writeIntentionEntry(storage, dateStr, patch) {
  if (!DATE_RE.test(dateStr) || !patch || typeof patch !== 'object') return {};
  const history = readIntentionHistory(storage);
  const existing = history[dateStr] || { intention: '', reflection: null, note: '', updatedAt: 0 };
  const merged = {
    ...existing,
    ...patch,
    updatedAt: Number.isFinite(patch.updatedAt) ? patch.updatedAt : Date.now(),
  };
  const next = normalizeIntentionHistory({ ...history, [dateStr]: merged });
  try {
    storage.setItem(INTENTION_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota failures
  }
  return next;
}
