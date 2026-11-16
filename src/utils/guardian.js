import { DEFAULT_GUARDIAN_SETTINGS } from './persistence.js';

const MINUTES_PER_DAY = 24 * 60;
const EVENING_WARM_START_MIN = 18 * 60; // 18:00

export function parseTimeMinutes(hhmm, fallbackMinutes = 0) {
  if (typeof hhmm !== 'string') return fallbackMinutes;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return fallbackMinutes;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isInCircularRange(nowMin, startMin, endMin) {
  if (startMin === endMin) return false;
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  return nowMin >= startMin || nowMin < endMin;
}

function elapsedFraction(nowMin, startMin, endMin) {
  const total = (endMin - startMin + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (total <= 0) return 1;
  const elapsed = (nowMin - startMin + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return Math.min(1, Math.max(0, elapsed / total));
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const round4 = (n) => Math.round(n * 10000) / 10000;

/**
 * Computes the current circadian color & warmth state regardless of whether a Pomodoro session is active.
 */
export function computeCircadianState(nowDate, rawSettings, options = {}) {
  const settings = { ...DEFAULT_GUARDIAN_SETTINGS, ...(rawSettings || {}) };
  const { meetingActive = false, breakEnforcementGrayscale = false } = options;

  if (breakEnforcementGrayscale && !meetingActive) {
    return {
      phase: 'break-enforcement',
      saturation: 0,
      warmth: 0.25,
      brightness: 0.92,
      label: '護眼黑白 · 偵測到休息期間仍在操作',
    };
  }

  if (!settings.circadianEnabled) {
    return {
      phase: 'day',
      saturation: 1,
      warmth: 0,
      brightness: 1,
      label: '日間自然色彩',
    };
  }

  if (meetingActive) {
    return {
      phase: 'meeting-shield',
      saturation: 1,
      warmth: settings.fluxWarmthEnabled ? 0.2 : 0,
      brightness: 1,
      label: '會議守護中 · 已暫緩強制變色與彈窗',
    };
  }

  const date = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const nowMin = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

  const windDownMin = parseTimeMinutes(settings.windDownStart, 23 * 60);
  const grayscaleMin = parseTimeMinutes(settings.grayscaleAt, 10);
  const wakeMin = parseTimeMinutes(settings.wakeTime, 6 * 60);
  const lunchStartMin = parseTimeMinutes(settings.lunchStart, 12 * 60 + 10);
  const lunchEndMin = parseTimeMinutes(settings.lunchEnd, 13 * 60);

  if (settings.lunchGrayscaleEnabled && isInCircularRange(nowMin, lunchStartMin, lunchEndMin)) {
    return {
      phase: 'lunch-grayscale',
      saturation: 0,
      warmth: 0.15,
      brightness: 0.95,
      label: '午休黑白守護中',
    };
  }

  if (isInCircularRange(nowMin, grayscaleMin, wakeMin)) {
    return {
      phase: 'midnight-grayscale',
      saturation: 0,
      warmth: settings.fluxWarmthEnabled ? 0.35 : 0,
      brightness: 0.88,
      label: '深夜黑白守護中',
    };
  }

  if (isInCircularRange(nowMin, windDownMin, grayscaleMin)) {
    const progress = elapsedFraction(nowMin, windDownMin, grayscaleMin);
    const saturation = round3(1 - progress);
    const warmth = settings.fluxWarmthEnabled ? round3(0.65 - 0.25 * progress) : 0;
    const brightness = round3(1 - 0.1 * progress);
    const pct = Math.round(saturation * 100);
    return {
      phase: 'wind-down',
      saturation,
      warmth,
      brightness,
      label: `日落退色 ${pct}%`,
    };
  }

  if (settings.fluxWarmthEnabled && isInCircularRange(nowMin, EVENING_WARM_START_MIN, windDownMin)) {
    const progress = elapsedFraction(nowMin, EVENING_WARM_START_MIN, windDownMin);
    const warmth = round3(0.15 + 0.5 * progress);
    return {
      phase: 'evening-warm',
      saturation: 1,
      warmth,
      brightness: 1,
      label: '日落暖光護眼中',
    };
  }

  return {
    phase: 'day',
    saturation: 1,
    warmth: 0,
    brightness: 1,
    label: '日間自然色彩',
  };
}

/**
 * Builds a 5x5 row-major MAGCOLOREFFECT matrix (25 floats) for Windows Magnification API.
 * Keeps monochrome pure R=G=B when saturation is 0 so grayscale has no yellow cast.
 */
export function buildColorMatrix({ saturation = 1, warmth = 0, brightness = 1 } = {}) {
  const s = Math.min(1, Math.max(0, Number.isFinite(saturation) ? saturation : 1));
  const w = Math.min(1, Math.max(0, Number.isFinite(warmth) ? warmth : 0));
  const b = Math.min(1, Math.max(0.2, Number.isFinite(brightness) ? brightness : 1));

  const lr = 0.2126;
  const lg = 0.7152;
  const lb = 0.0722;

  const wR = b;
  const wG = s === 0 ? b : b * (1 - 0.16 * w);
  const wB = s === 0 ? b : b * (1 - 0.38 * w);

  const inv = 1 - s;

  return [
    round4((lr * inv + s) * wR), round4(lr * inv * wG), round4(lr * inv * wB), 0, 0,
    round4(lg * inv * wR), round4((lg * inv + s) * wG), round4(lg * inv * wB), 0, 0,
    round4(lb * inv * wR), round4(lb * inv * wG), round4((lb * inv + s) * wB), 0, 0,
    0, 0, 0, 1, 0,
    0, 0, 0, 0, 1,
  ];
}

export function isIdentityColorMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length !== 25) return true;
  const identity = [
    1, 0, 0, 0, 0,
    0, 1, 0, 0, 0,
    0, 0, 1, 0, 0,
    0, 0, 0, 1, 0,
    0, 0, 0, 0, 1,
  ];
  return identity.every((v, i) => Math.abs(matrix[i] - v) < 0.001);
}

/**
 * Tracks continuous keyboard/mouse activity during breaks so "fake rests" gently escalate to grayscale or breathing overlay.
 */
export function evaluateSmartRest({
  isBreakActive = false,
  idleSeconds = 0,
  activeBreakSeconds = 0,
  elapsedStepSeconds = 2,
  meetingActive = false,
  smartRestEnabled = true,
}) {
  if (!isBreakActive || !smartRestEnabled || meetingActive) {
    return {
      activeBreakSeconds: 0,
      enforceGrayscale: false,
      triggerStrictOverlay: false,
    };
  }

  let nextActive = activeBreakSeconds;
  if (idleSeconds < 4) {
    nextActive += Math.max(0, elapsedStepSeconds);
  } else if (idleSeconds >= 8) {
    nextActive = 0;
  }

  return {
    activeBreakSeconds: nextActive,
    enforceGrayscale: nextActive >= 25,
    triggerStrictOverlay: nextActive >= 55,
  };
}

/**
 * Passive Sedentary Radar: tracks seated computer use while no Pomodoro timer is running.
 */
export function evaluateSedentaryRadar({
  isTimerActive = false,
  idleSeconds = 0,
  passiveSeatedSeconds = 0,
  elapsedStepSeconds = 2,
  limitMinutes = 45,
  meetingActive = false,
  sedentaryRadarEnabled = true,
}) {
  if (isTimerActive || !sedentaryRadarEnabled) {
    return {
      passiveSeatedSeconds: 0,
      shouldRemind: false,
    };
  }

  if (idleSeconds >= 300) {
    return {
      passiveSeatedSeconds: 0,
      shouldRemind: false,
    };
  }

  const nextSeated =
    idleSeconds < 60
      ? passiveSeatedSeconds + Math.max(0, elapsedStepSeconds)
      : passiveSeatedSeconds;

  const thresholdSeconds = Math.max(15, limitMinutes) * 60;
  return {
    passiveSeatedSeconds: nextSeated,
    shouldRemind: nextSeated >= thresholdSeconds && !meetingActive,
  };
}
