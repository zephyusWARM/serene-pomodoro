import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildColorMatrix,
  computeCircadianState,
  estimateColorTempKelvin,
  evaluateSedentaryRadar,
  evaluateSmartRest,
  formatOledLuminanceLabel,
  formatWarmthKelvinLabel,
  isIdentityColorMatrix,
  parseRegConsentActive,
} from '../src/utils/guardian.js';

const at = (h, m) => new Date(2026, 10, 16, h, m, 0);

test('circadian state covers day, f.lux warmth, 23:00 progressive wind-down, 00:10 forced grayscale, and lunch', () => {
  const day = computeCircadianState(at(14, 0));
  assert.equal(day.phase, 'day');
  assert.equal(day.saturation, 1);
  assert.equal(day.warmth, 0);

  const evening = computeCircadianState(at(20, 30));
  assert.equal(evening.phase, 'evening-warm');
  assert.equal(evening.saturation, 1);
  assert.ok(evening.warmth > 0.2);

  const windMid = computeCircadianState(at(23, 35));
  assert.equal(windMid.phase, 'wind-down');
  assert.equal(windMid.saturation, 0.5);

  const afterMidnight = computeCircadianState(at(0, 10));
  assert.equal(afterMidnight.phase, 'midnight-grayscale');
  assert.equal(afterMidnight.saturation, 0);

  const lunch = computeCircadianState(at(12, 20), { lunchGrayscaleEnabled: true });
  assert.equal(lunch.phase, 'lunch-grayscale');
  assert.equal(lunch.saturation, 0);
});

test('meeting shield suppresses forced grayscale and color matrix stays pure monochrome at saturation 0', () => {
  const suppressed = computeCircadianState(at(0, 25), {}, { meetingActive: true });
  assert.equal(suppressed.phase, 'meeting-shield');
  assert.equal(suppressed.saturation, 1);

  const identity = buildColorMatrix({ saturation: 1, warmth: 0, brightness: 1 });
  assert.equal(isIdentityColorMatrix(identity), true);

  const mono = buildColorMatrix({ saturation: 0, warmth: 0.5, brightness: 0.9 });
  assert.equal(isIdentityColorMatrix(mono), false);
  // Pure neutral monochrome: each row's RGB columns must match so grayscale never turns yellow
  assert.equal(mono[0], mono[1]);
  assert.equal(mono[1], mono[2]);
  assert.equal(mono[5], mono[6]);
  assert.equal(mono[6], mono[7]);
});

test('smart rest enforcement escalates on active input during breaks unless meeting shield is on', () => {
  const idle = evaluateSmartRest({ isBreakActive: true, idleSeconds: 12, activeBreakSeconds: 20 });
  assert.equal(idle.activeBreakSeconds, 0);
  assert.equal(idle.enforceGrayscale, false);

  const active = evaluateSmartRest({ isBreakActive: true, idleSeconds: 1, activeBreakSeconds: 24, elapsedStepSeconds: 2 });
  assert.equal(active.activeBreakSeconds, 26);
  assert.equal(active.enforceGrayscale, true);
  assert.equal(active.triggerStrictOverlay, false);

  const strict = evaluateSmartRest({ isBreakActive: true, idleSeconds: 0, activeBreakSeconds: 54, elapsedStepSeconds: 2 });
  assert.equal(strict.triggerStrictOverlay, true);

  const meeting = evaluateSmartRest({ isBreakActive: true, idleSeconds: 0, activeBreakSeconds: 60, meetingActive: true });
  assert.equal(meeting.enforceGrayscale, false);
  assert.equal(meeting.triggerStrictOverlay, false);
});

test('passive sedentary radar tracks idle computer use and resets on timer start or 5m away', () => {
  const ticked = evaluateSedentaryRadar({ isTimerActive: false, idleSeconds: 2, passiveSeatedSeconds: 44 * 60, elapsedStepSeconds: 60, limitMinutes: 45 });
  assert.equal(ticked.shouldRemind, true);

  const away = evaluateSedentaryRadar({ isTimerActive: false, idleSeconds: 320, passiveSeatedSeconds: 2000 });
  assert.equal(away.passiveSeatedSeconds, 0);
  assert.equal(away.shouldRemind, false);

  const timing = evaluateSedentaryRadar({ isTimerActive: true, idleSeconds: 1, passiveSeatedSeconds: 2000 });
  assert.equal(timing.passiveSeatedSeconds, 0);
});

test('OLED luminance helper estimates physical gamma-2.2 brightness across presets', () => {
  assert.equal(formatOledLuminanceLabel(0), '100% 原亮度');
  assert.equal(formatOledLuminanceLabel(50), '約 22%（1/5）');
  assert.equal(formatOledLuminanceLabel(65), '約原亮度 1/10');
  assert.equal(formatOledLuminanceLabel(80), '約 3%（1/34）');
  assert.equal(formatOledLuminanceLabel(90), '約 0.6%（1/158）');
  assert.equal(formatOledLuminanceLabel(100), '0% 純黑無光');
});

test('night color modes let users pick pure blue-light filter or soft desaturation instead of forced grayscale', () => {
  const warmWind = computeCircadianState(at(23, 35), { nightColorMode: 'warm-color' });
  assert.equal(warmWind.phase, 'wind-down-warm');
  assert.equal(warmWind.saturation, 1);
  assert.ok(warmWind.warmth > 0.6);

  const warmMidnight = computeCircadianState(at(0, 30), { nightColorMode: 'warm-color' });
  assert.equal(warmMidnight.phase, 'midnight-warm');
  assert.equal(warmMidnight.saturation, 1);
  assert.ok(warmMidnight.warmth > 0.7);

  const warmLunch = computeCircadianState(at(12, 25), {
    lunchGrayscaleEnabled: true,
    nightColorMode: 'warm-color',
  });
  assert.equal(warmLunch.phase, 'lunch-warm');
  assert.equal(warmLunch.saturation, 1);

  const softMidnight = computeCircadianState(at(0, 30), { nightColorMode: 'soft-desat' });
  assert.equal(softMidnight.phase, 'midnight-soft');
  assert.equal(softMidnight.saturation, 0.35);
  assert.ok(softMidnight.warmth > 0.5);
});

test('all-day warm mode, warm monochrome, color snooze, and warm smart-rest work coherently', () => {
  const allDay = computeCircadianState(at(14, 0), {
    circadianEnabled: false,
    alwaysWarmEnabled: true,
    warmthIntensity: 80,
  });
  assert.equal(allDay.phase, 'always-warm');
  assert.equal(allDay.saturation, 1);
  assert.equal(allDay.warmth, 0.8);

  // alwaysWarmEnabled must not be weakened at 18:05 by the evening-warm ramp
  const eveningFloor = computeCircadianState(at(18, 5), {
    circadianEnabled: true,
    fluxWarmthEnabled: true,
    alwaysWarmEnabled: true,
    warmthIntensity: 80,
  });
  assert.equal(eveningFloor.phase, 'evening-warm');
  assert.equal(eveningFloor.warmth, 0.8);

  const snoozed = computeCircadianState(at(0, 30), { nightColorMode: 'grayscale' }, { colorSnoozed: true });
  assert.equal(snoozed.phase, 'color-snoozed');
  assert.equal(snoozed.saturation, 1);
  assert.equal(snoozed.warmth, 0);

  const warmRest = computeCircadianState(
    at(14, 0),
    { smartRestMode: 'warm-dim' },
    { breakEnforcementGrayscale: true }
  );
  assert.equal(warmRest.phase, 'break-enforcement-warm');
  assert.equal(warmRest.saturation, 1);
  assert.ok(warmRest.warmth > 0.7);

  const neutralMono = buildColorMatrix({ saturation: 0, warmth: 0.6, brightness: 0.9, monochromeWarmth: false });
  assert.equal(neutralMono[0], neutralMono[1]);
  assert.equal(neutralMono[1], neutralMono[2]);

  const warmMono = buildColorMatrix({ saturation: 0, warmth: 0.6, brightness: 0.9, monochromeWarmth: true });
  assert.ok(warmMono[0] > warmMono[1]);
  assert.ok(warmMono[1] > warmMono[2]);

  assert.equal(estimateColorTempKelvin(0), 6500);
  assert.equal(estimateColorTempKelvin(1), 2700);
  assert.match(formatWarmthKelvinLabel(85), /2700K|K 深夜燭光/);
});

test('parseRegConsentActive detects active mic/cam subkeys and ignores stopped sessions', () => {
  const activeDump = [
    'HKEY_CURRENT_USER\\...\\microphone\\AppA',
    '    LastUsedTimeStart    REG_QWORD    0x1dd6617758525da',
    '    LastUsedTimeStop    REG_QWORD    0x1dd661775999999',
    '',
    'HKEY_CURRENT_USER\\...\\microphone\\Zoom',
    '    LastUsedTimeStart    REG_QWORD    0x1dd6618858525da',
    '    LastUsedTimeStop    REG_QWORD    0x0',
  ].join('\r\n');
  assert.equal(parseRegConsentActive(activeDump), true);

  const paddedZeroDump = [
    'HKEY_CURRENT_USER\\...\\webcam\\Teams',
    '    LastUsedTimeStart    REG_QWORD    0x1dd6618858525da',
    '    LastUsedTimeStop    REG_QWORD    0x00000000',
  ].join('\r\n');
  assert.equal(parseRegConsentActive(paddedZeroDump), true);

  const stoppedDump = [
    'HKEY_CURRENT_USER\\...\\microphone\\AppA',
    '    LastUsedTimeStart    REG_QWORD    0x1dd6617758525da',
    '    LastUsedTimeStop    REG_QWORD    0x1dd661775999999',
  ].join('\r\n');
  assert.equal(parseRegConsentActive(stoppedDump), false);
  assert.equal(parseRegConsentActive(''), false);
});
