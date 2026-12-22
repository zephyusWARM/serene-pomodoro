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
 * Estimates correlated color temperature in Kelvin from warmth (0..1), mapping 6500K down to 2700K.
 */
export function estimateColorTempKelvin(warmth = 0) {
  const w = Math.min(1, Math.max(0, Number.isFinite(warmth) ? warmth : 0));
  const raw = 6500 - 3800 * Math.pow(w, 0.85);
  return Math.round(raw / 50) * 50;
}

/**
 * Formats a concise Chinese + Kelvin label for the user's warmthIntensity setting (10..100).
 */
export function formatWarmthKelvinLabel(warmthIntensity = 65) {
  const clamped = Math.min(100, Math.max(10, Number.isFinite(warmthIntensity) ? warmthIntensity : 65));
  const k = estimateColorTempKelvin(clamped / 100);
  if (clamped <= 30) return `約 ${k}K 自然暖白`;
  if (clamped <= 55) return `約 ${k}K 柔和暖光`;
  if (clamped <= 75) return `約 ${k}K 日落琥珀`;
  return `約 ${k}K 深夜燭光`;
}

/**
 * Parses `reg.exe query <ConsentStore> /s` output and returns true if any app subkey has
 * a non-zero LastUsedTimeStart paired with LastUsedTimeStop == 0x0.
 */
export function parseRegConsentActive(stdout) {
  if (typeof stdout !== 'string' || !stdout) return false;
  const blocks = stdout.split(/(?:\r?\n){2,}/);
  const startRe = /LastUsedTimeStart\s+REG_QWORD\s+0x(?!0+\b)[0-9a-fA-F]+/i;
  const stopZeroRe = /LastUsedTimeStop\s+REG_QWORD\s+0x0+\b/i;
  return blocks.some((block) => startRe.test(block) && stopZeroRe.test(block));
}

/**
 * Computes the current circadian color & warmth state regardless of whether a Pomodoro session is active.
 */
export function computeCircadianState(nowDate, rawSettings, options = {}) {
  const settings = { ...DEFAULT_GUARDIAN_SETTINGS, ...(rawSettings || {}) };
  const { meetingActive = false, breakEnforcementGrayscale = false, colorSnoozed = false } = options;

  const safeWarmthIntensity = Number.isFinite(settings.warmthIntensity)
    ? Math.min(100, Math.max(10, settings.warmthIntensity))
    : 65;
  const intensityScale = safeWarmthIntensity / 65;
  const alwaysWarmFloor = settings.alwaysWarmEnabled
    ? round3(Math.min(1, Math.max(0.15, safeWarmthIntensity / 100)))
    : 0;
  const clampW = (v) => round3(Math.min(1, Math.max(0, v)));
  const withWarmFloor = (v) => round3(Math.max(alwaysWarmFloor, clampW(v)));
  const monoWarm = Boolean(settings.grayscaleWarmthEnabled);

  // Priority 1: Smart Rest Enforcement
  if (breakEnforcementGrayscale && !meetingActive) {
    if (settings.smartRestMode === 'warm-dim') {
      return {
        phase: 'break-enforcement-warm',
        saturation: 1,
        warmth: 0.78,
        brightness: 0.88,
        monochromeWarmth: false,
        label: '護眼暖光 · 偵測到休息期間仍在操作',
      };
    }
    return {
      phase: 'break-enforcement',
      saturation: 0,
      warmth: 0.25,
      brightness: 0.92,
      monochromeWarmth: monoWarm,
      label: '護眼黑白 · 偵測到休息期間仍在操作',
    };
  }

  // Priority 2: Temporary Color Snooze
  if (colorSnoozed) {
    return {
      phase: 'color-snoozed',
      saturation: 1,
      warmth: 0,
      brightness: 1,
      monochromeWarmth: false,
      label: '已暫停變色 · 原色顯示中',
    };
  }

  // Priority 3: Meeting Shield
  if (meetingActive && (settings.circadianEnabled || settings.alwaysWarmEnabled)) {
    return {
      phase: 'meeting-shield',
      saturation: 1,
      warmth: settings.fluxWarmthEnabled ? 0.2 : 0,
      brightness: 1,
      monochromeWarmth: false,
      label: '會議守護中 · 已暫緩強制變色與彈窗',
    };
  }

  // Priority 4: Scheduled Circadian & Lunch Windows
  if (settings.circadianEnabled) {
    const date = nowDate instanceof Date ? nowDate : new Date(nowDate);
    const nowMin = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

    const windDownMin = parseTimeMinutes(settings.windDownStart, 23 * 60);
    const grayscaleMin = parseTimeMinutes(settings.grayscaleAt, 10);
    const wakeMin = parseTimeMinutes(settings.wakeTime, 6 * 60);
    const lunchStartMin = parseTimeMinutes(settings.lunchStart, 12 * 60 + 10);
    const lunchEndMin = parseTimeMinutes(settings.lunchEnd, 13 * 60);

    if (settings.lunchGrayscaleEnabled && isInCircularRange(nowMin, lunchStartMin, lunchEndMin)) {
      if (settings.nightColorMode === 'warm-color') {
        return {
          phase: 'lunch-warm',
          saturation: 1,
          warmth: withWarmFloor(0.6 * intensityScale),
          brightness: 0.95,
          monochromeWarmth: false,
          label: '午休濾藍光護眼中',
        };
      }
      if (settings.nightColorMode === 'soft-desat') {
        return {
          phase: 'lunch-soft',
          saturation: 0.35,
          warmth: withWarmFloor(0.5 * intensityScale),
          brightness: 0.95,
          monochromeWarmth: false,
          label: '午休柔彩護眼中',
        };
      }
      return {
        phase: 'lunch-grayscale',
        saturation: 0,
        warmth: monoWarm ? withWarmFloor(0.15 * intensityScale) : withWarmFloor(0.15),
        brightness: 0.95,
        monochromeWarmth: monoWarm,
        label: '午休黑白守護中',
      };
    }

    if (isInCircularRange(nowMin, grayscaleMin, wakeMin)) {
      if (settings.nightColorMode === 'warm-color') {
        return {
          phase: 'midnight-warm',
          saturation: 1,
          warmth: withWarmFloor(Math.max(0.2, clampW(0.85 * intensityScale))),
          brightness: 0.9,
          monochromeWarmth: false,
          label: '深夜濾藍光守護（保留全彩）',
        };
      }
      if (settings.nightColorMode === 'soft-desat') {
        return {
          phase: 'midnight-soft',
          saturation: 0.35,
          warmth: withWarmFloor(Math.max(0.2, clampW(0.78 * intensityScale))),
          brightness: 0.9,
          monochromeWarmth: false,
          label: '深夜柔彩濾藍光守護中',
        };
      }
      return {
        phase: 'midnight-grayscale',
        saturation: 0,
        warmth: settings.fluxWarmthEnabled ? withWarmFloor(0.35 * intensityScale) : alwaysWarmFloor,
        brightness: 0.88,
        monochromeWarmth: monoWarm,
        label: monoWarm ? '深夜暖墨黑白守護中' : '深夜黑白守護中',
      };
    }

    if (isInCircularRange(nowMin, windDownMin, grayscaleMin)) {
      const progress = elapsedFraction(nowMin, windDownMin, grayscaleMin);
      if (settings.nightColorMode === 'warm-color') {
        return {
          phase: 'wind-down-warm',
          saturation: 1,
          warmth: withWarmFloor(Math.max(0.18, clampW((0.65 + 0.2 * progress) * intensityScale))),
          brightness: round3(1 - 0.08 * progress),
          monochromeWarmth: false,
          label: '夜間濾藍光護眼中',
        };
      }
      if (settings.nightColorMode === 'soft-desat') {
        const saturation = round3(1 - 0.65 * progress);
        return {
          phase: 'wind-down-soft',
          saturation,
          warmth: withWarmFloor(Math.max(0.18, clampW((0.65 + 0.13 * progress) * intensityScale))),
          brightness: round3(1 - 0.09 * progress),
          monochromeWarmth: false,
          label: `夜間柔彩 ${Math.round(saturation * 100)}%`,
        };
      }
      const saturation = round3(1 - progress);
      const warmth = settings.fluxWarmthEnabled
        ? withWarmFloor((0.65 - 0.25 * progress) * intensityScale)
        : alwaysWarmFloor;
      const brightness = round3(1 - 0.1 * progress);
      const pct = Math.round(saturation * 100);
      return {
        phase: 'wind-down',
        saturation,
        warmth,
        brightness,
        monochromeWarmth: monoWarm,
        label: `日落退色 ${pct}%`,
      };
    }

    if (
      settings.fluxWarmthEnabled &&
      isInCircularRange(windDownMin, EVENING_WARM_START_MIN + 1, 6 * 60) &&
      isInCircularRange(nowMin, EVENING_WARM_START_MIN, windDownMin)
    ) {
      const progress = elapsedFraction(nowMin, EVENING_WARM_START_MIN, windDownMin);
      const warmth = withWarmFloor((0.15 + 0.5 * progress) * intensityScale);
      return {
        phase: 'evening-warm',
        saturation: 1,
        warmth,
        brightness: 1,
        monochromeWarmth: false,
        label: '日落暖光護眼中',
      };
    }
  }

  // Priority 5: All-Day Immediate Blue-Light Filter
  if (settings.alwaysWarmEnabled && !meetingActive) {
    return {
      phase: 'always-warm',
      saturation: 1,
      warmth: alwaysWarmFloor,
      brightness: 1,
      monochromeWarmth: false,
      label: '全時濾藍光護眼中',
    };
  }

  return {
    phase: 'day',
    saturation: 1,
    warmth: 0,
    brightness: 1,
    monochromeWarmth: false,
    label: '日間自然色彩',
  };
}

/**
 * Builds a 5x5 row-major MAGCOLOREFFECT matrix (25 floats) for Windows Magnification API.
 * Uses Planckian-inspired RGB multipliers to filter blue light up to ~2700K.
 * Keeps monochrome pure R=G=B when saturation is 0 and monochromeWarmth is false.
 */
export function buildColorMatrix({ saturation = 1, warmth = 0, brightness = 1, monochromeWarmth = false } = {}) {
  const s = Math.min(1, Math.max(0, Number.isFinite(saturation) ? saturation : 1));
  const w = Math.min(1, Math.max(0, Number.isFinite(warmth) ? warmth : 0));
  const b = Math.min(1, Math.max(0.2, Number.isFinite(brightness) ? brightness : 1));

  const lr = 0.2126;
  const lg = 0.7152;
  const lb = 0.0722;

  const applyWarmth = s > 0 || Boolean(monochromeWarmth);
  const wR = b;
  const wG = applyWarmth ? b * (1 - 0.28 * w) : b;
  const wB = applyWarmth ? b * (1 - 0.64 * w) : b;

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

/**
 * Estimates perceived physical OLED luminance remaining for a 2.2-gamma black veil overlay.
 */
export function formatOledLuminanceLabel(dimPercent) {
  if (!Number.isFinite(dimPercent) || dimPercent <= 0) return '100% 原亮度';
  if (dimPercent >= 100) return '0% 純黑無光';
  const remain = Math.pow((100 - dimPercent) / 100, 2.2);
  const pct = remain * 100;
  if (pct >= 8.5 && pct <= 11.5) return '約原亮度 1/10';
  if (pct >= 1) {
    return `約 ${Math.round(pct)}%（1/${Math.round(1 / remain)}）`;
  }
  return `約 ${pct.toFixed(1)}%（1/${Math.round(1 / remain)}）`;
}
