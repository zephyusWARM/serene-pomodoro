import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GUARDIAN_SETTINGS,
  normalizeGuardianSettings,
  normalizeIntentionHistory,
  normalizeSettings,
  normalizeStats,
  readGuardianSettings,
  readIntentionHistory,
  readStats,
  writeIntentionEntry,
} from '../src/utils/persistence.js';

test('invalid stored settings cannot crash rendering or produce NaN timers', () => {
  for (const value of [null, [], 1, { focusDuration: -1, taskName: {}, shortBreakDuration: '5', longBreakDuration: 0 }]) {
    const settings = normalizeSettings(value);
    assert.equal(settings.focusDuration, 25);
    assert.equal(settings.taskName, '');
    assert.equal(settings.shortBreakDuration, 5);
    assert.equal(settings.longBreakDuration, 15);
  }
});
test('valid user preferences survive normalization', () => {
  assert.deepEqual(normalizeSettings({ focusDuration: 60, shortBreakDuration: 1, longBreakDuration: 30, taskName: '深度工作', ambientSound: 'rain' }), {
    focusDuration: 60, shortBreakDuration: 1, longBreakDuration: 30, taskName: '深度工作', ambientSound: 'rain', notificationType: 'chime',
  });
});
test('stats retain valid counts and recover from malformed JSON and shape', () => {
  for (const raw of ['{broken', 'null', '[]', '"oops"']) assert.deepEqual(readStats({ getItem: () => raw }), {});
  assert.deepEqual(normalizeStats({ '2026-09-21': 4, '2026-09-20': '2', '2026-09-19': -1, bad: 1 }), { '2026-09-21': 4 });
});

test('guardian settings recover from invalid fields and retain valid schedules', () => {
  assert.deepEqual(readGuardianSettings({ getItem: () => '{broken' }), DEFAULT_GUARDIAN_SETTINGS);
  const parsed = normalizeGuardianSettings({
    circadianEnabled: false,
    windDownStart: '22:45',
    grayscaleAt: '99:99',
    sedentaryLimitMinutes: 30,
    meetingManualMode: true,
  });
  assert.equal(parsed.circadianEnabled, false);
  assert.equal(parsed.windDownStart, '22:45');
  assert.equal(parsed.grayscaleAt, '00:10');
  assert.equal(parsed.sedentaryLimitMinutes, 30);
  assert.equal(parsed.meetingManualMode, true);
});

test('intention history normalizes valid entries and merges morning/evening updates', () => {
  assert.deepEqual(normalizeIntentionHistory({ bad: {}, '2026-11-16': { intention: '專注一點', reflection: 'invalid' } }), {
    '2026-11-16': { intention: '專注一點', reflection: null, note: '', updatedAt: 0 },
  });
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  writeIntentionEntry(storage, '2026-11-16', { intention: '平靜一點', updatedAt: 100 });
  writeIntentionEntry(storage, '2026-11-16', { reflection: 'fulfilled', note: '完成收工', updatedAt: 200 });
  assert.deepEqual(readIntentionHistory(storage), {
    '2026-11-16': { intention: '平靜一點', reflection: 'fulfilled', note: '完成收工', updatedAt: 200 },
  });
});
