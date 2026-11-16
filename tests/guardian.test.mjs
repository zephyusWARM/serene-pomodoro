import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildColorMatrix,
  computeCircadianState,
  evaluateSedentaryRadar,
  evaluateSmartRest,
  isIdentityColorMatrix,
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
