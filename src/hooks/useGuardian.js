import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_GUARDIAN_SETTINGS,
  GUARDIAN_SETTINGS_KEY,
  normalizeGuardianSettings,
  readGuardianSettings,
} from '../utils/persistence';
import {
  buildColorMatrix,
  computeCircadianState,
  evaluateSedentaryRadar,
  evaluateSmartRest,
} from '../utils/guardian';

const POLL_MS = 1000;

export default function useGuardian({ isTimerActive = false, mode = 'focus' } = {}) {
  const [guardianSettings, setGuardianSettings] = useState(() => readGuardianSettings(localStorage));
  const [micOrCamActive, setMicOrCamActive] = useState(false);
  const [circadianState, setCircadianState] = useState(() =>
    computeCircadianState(new Date(Date.now()), readGuardianSettings(localStorage))
  );
  const [smartRestEnforced, setSmartRestEnforced] = useState(false);
  const [sedentaryAlertVisible, setSedentaryAlertVisible] = useState(false);
  const [sedentaryMinutes, setSedentaryMinutes] = useState(0);
  const [oledDimmerEnabled, setOledDimmerEnabled] = useState(false);
  const [oledDimmerPureBlack, setOledDimmerPureBlack] = useState(false);
  const [colorSnoozeUntil, setColorSnoozeUntil] = useState(0);
  const [colorSnoozeActive, setColorSnoozeActive] = useState(false);
  const [colorSnoozeRemainingMinutes, setColorSnoozeRemainingMinutes] = useState(0);

  const colorSnoozeUntilRef = useRef(0);
  useEffect(() => {
    colorSnoozeUntilRef.current = colorSnoozeUntil;
  }, [colorSnoozeUntil]);

  const dimmerStateRef = useRef({ enabled: false, pureBlack: false });
  useEffect(() => {
    dimmerStateRef.current = { enabled: oledDimmerEnabled, pureBlack: oledDimmerPureBlack };
  }, [oledDimmerEnabled, oledDimmerPureBlack]);

  const settingsRef = useRef(guardianSettings);
  useEffect(() => {
    settingsRef.current = guardianSettings;
    try {
      localStorage.setItem(GUARDIAN_SETTINGS_KEY, JSON.stringify(guardianSettings));
    } catch {
      // ignore storage errors
    }
  }, [guardianSettings]);

  const clearColorSnooze = useCallback(() => {
    if (colorSnoozeUntilRef.current > 0) {
      colorSnoozeUntilRef.current = 0;
      setColorSnoozeUntil(0);
      setColorSnoozeActive(false);
      setColorSnoozeRemainingMinutes(0);
    }
  }, []);

  const updateGuardianSetting = useCallback((key, value) => {
    if (key === 'nightColorMode' || (key === 'alwaysWarmEnabled' && value === true)) {
      clearColorSnooze();
    }
    setGuardianSettings((prev) => normalizeGuardianSettings({ ...prev, [key]: value }));
  }, [clearColorSnooze]);

  const toggleMeetingManual = useCallback(() => {
    setGuardianSettings((prev) =>
      normalizeGuardianSettings({ ...prev, meetingManualMode: !prev.meetingManualMode })
    );
  }, []);

  const toggleColorSnooze = useCallback((minutes = 30) => {
    const now = Date.now();
    if (colorSnoozeUntilRef.current > now) {
      colorSnoozeUntilRef.current = 0;
      setColorSnoozeUntil(0);
      setColorSnoozeActive(false);
      setColorSnoozeRemainingMinutes(0);
      return false;
    }
    const safeMinutes = Number.isFinite(minutes) && minutes > 0 ? minutes : 30;
    const until = now + safeMinutes * 60 * 1000;
    colorSnoozeUntilRef.current = until;
    setColorSnoozeUntil(until);
    setColorSnoozeActive(true);
    setColorSnoozeRemainingMinutes(Math.max(1, Math.ceil(safeMinutes)));
    return true;
  }, []);

  const cycleNightColorMode = useCallback(() => {
    clearColorSnooze();
    const order = ['warm-color', 'soft-desat', 'grayscale'];
    setGuardianSettings((prev) => {
      const idx = order.indexOf(prev.nightColorMode);
      const nextMode = order[(idx + 1) % order.length];
      return normalizeGuardianSettings({ ...prev, nightColorMode: nextMode });
    });
  }, [clearColorSnooze]);

  useEffect(() => {
    const offQuick = window.electronAPI?.onGuardianQuickAction?.((action) => {
      if (!action || typeof action !== 'object') return;
      if (action.type === 'set-night-mode') {
        if (['grayscale', 'soft-desat', 'warm-color'].includes(action.mode)) {
          clearColorSnooze();
          setGuardianSettings((prev) =>
            normalizeGuardianSettings({ ...prev, nightColorMode: action.mode })
          );
        }
      } else if (action.type === 'cycle-night-mode') {
        cycleNightColorMode();
      } else if (action.type === 'toggle-always-warm') {
        const turningOn = !settingsRef.current?.alwaysWarmEnabled;
        if (turningOn) clearColorSnooze();
        setGuardianSettings((prev) =>
          normalizeGuardianSettings({ ...prev, alwaysWarmEnabled: !prev.alwaysWarmEnabled })
        );
      } else if (action.type === 'toggle-color-snooze') {
        toggleColorSnooze(30);
      }
    });
    return () => {
      offQuick?.();
    };
  }, [clearColorSnooze, cycleNightColorMode, toggleColorSnooze]);

  useEffect(() => {
    const initialPercent = settingsRef.current?.oledDimmerPercent ?? 65;
    window.electronAPI?.setOledDimmer?.({
      enabled: false,
      percent: initialPercent,
      pureBlack: false,
    });
    const offDimmer = window.electronAPI?.onOledDimmerChanged?.((next) => {
      if (!next || typeof next !== 'object') return;
      const nextEnabled = Boolean(next.enabled);
      const nextPureBlack = nextEnabled && Boolean(next.pureBlack);
      dimmerStateRef.current = { enabled: nextEnabled, pureBlack: nextPureBlack };
      setOledDimmerEnabled(nextEnabled);
      setOledDimmerPureBlack(nextPureBlack);
      if (
        Number.isInteger(next.percent) &&
        next.percent >= 10 &&
        next.percent <= 92 &&
        next.percent !== settingsRef.current?.oledDimmerPercent
      ) {
        setGuardianSettings((prev) =>
          normalizeGuardianSettings({ ...prev, oledDimmerPercent: next.percent })
        );
      }
    });
    return () => {
      offDimmer?.();
    };
  }, []);

  const toggleOledDimmer = useCallback((forcedEnabled) => {
    const nextEnabled =
      typeof forcedEnabled === 'boolean' ? forcedEnabled : !dimmerStateRef.current.enabled;
    const pct = settingsRef.current?.oledDimmerPercent ?? 65;
    dimmerStateRef.current = { enabled: nextEnabled, pureBlack: false };
    setOledDimmerEnabled(nextEnabled);
    setOledDimmerPureBlack(false);
    window.electronAPI?.setOledDimmer?.({
      enabled: nextEnabled,
      percent: pct,
      pureBlack: false,
      noticeText: nextEnabled ? `螢幕調暗：${pct}% 遮罩` : '',
    });
  }, []);

  const setOledDimmerPercent = useCallback((rawPercent, autoEnable = true) => {
    const parsed = Number(rawPercent);
    const clamped = Math.min(92, Math.max(10, Math.round(Number.isFinite(parsed) ? parsed : 65)));
    const nextEnabled = autoEnable ? true : dimmerStateRef.current.enabled;
    dimmerStateRef.current = { enabled: nextEnabled, pureBlack: false };
    setOledDimmerEnabled(nextEnabled);
    setOledDimmerPureBlack(false);
    setGuardianSettings((prev) =>
      normalizeGuardianSettings({ ...prev, oledDimmerPercent: clamped })
    );
    window.electronAPI?.setOledDimmer?.({
      enabled: nextEnabled,
      percent: clamped,
      pureBlack: false,
    });
  }, []);

  const toggleOledPureBlack = useCallback(() => {
    const { enabled, pureBlack } = dimmerStateRef.current;
    const nextPureBlack = !(enabled && pureBlack);
    const pct = settingsRef.current?.oledDimmerPercent ?? 65;
    dimmerStateRef.current = { enabled: true, pureBlack: nextPureBlack };
    setOledDimmerEnabled(true);
    setOledDimmerPureBlack(nextPureBlack);
    window.electronAPI?.setOledDimmer?.({
      enabled: true,
      percent: pct,
      pureBlack: nextPureBlack,
      noticeText: nextPureBlack ? '' : `螢幕調暗：${pct}% 遮罩`,
    });
  }, []);

  const timerStateRef = useRef({ isTimerActive, mode });
  const activeBreakSecondsRef = useRef(0);
  const passiveSeatedSecondsRef = useRef(0);
  const strictOverlayTriggeredRef = useRef(false);
  const sedentarySnoozedUntilRef = useRef(0);
  const lastEvalNowRef = useRef(null);
  const lastSyncKeyRef = useRef('');
  const evalSeqRef = useRef(0);
  const browserLastActivityRef = useRef(null);

  useEffect(() => {
    timerStateRef.current = { isTimerActive, mode };
    if (mode === 'focus' || !isTimerActive) {
      activeBreakSecondsRef.current = 0;
      if (strictOverlayTriggeredRef.current) {
        strictOverlayTriggeredRef.current = false;
        window.electronAPI?.closeOverlay?.();
      }
    }
  }, [isTimerActive, mode]);

  // Browser-only fallback idle tracker when running outside Electron
  useEffect(() => {
    if (window.electronAPI?.isElectron) return;
    if (browserLastActivityRef.current === null) {
      browserLastActivityRef.current = Date.now();
    }
    const markActive = () => {
      browserLastActivityRef.current = Date.now();
    };
    window.addEventListener('mousemove', markActive, { passive: true });
    window.addEventListener('keydown', markActive, { passive: true });
    return () => {
      window.removeEventListener('mousemove', markActive);
      window.removeEventListener('keydown', markActive);
    };
  }, []);

  // Reset accumulators on real OS suspend / resume so sleep is never billed as active sitting
  useEffect(() => {
    const resetOnSleep = () => {
      lastEvalNowRef.current = Date.now();
      activeBreakSecondsRef.current = 0;
      passiveSeatedSecondsRef.current = 0;
      setSmartRestEnforced(false);
    };
    const offSuspend = window.electronAPI?.onSystemSuspended?.(resetOnSleep);
    const offResume = window.electronAPI?.onSystemResumed?.(resetOnSleep);
    return () => {
      offSuspend?.();
      offResume?.();
    };
  }, []);

  const evaluateOnce = useCallback(async () => {
    const seq = ++evalSeqRef.current;

    const initialNow = Date.now();
    const lastBrowserActivity = browserLastActivityRef.current ?? initialNow;
    let idleSeconds = Math.max(0, (initialNow - lastBrowserActivity) / 1000);
    let hardwareMicOrCam = false;

    if (window.electronAPI?.getSystemTelemetry) {
      try {
        const telemetry = await window.electronAPI.getSystemTelemetry();
        if (telemetry && typeof telemetry.idleSeconds === 'number') {
          idleSeconds = telemetry.idleSeconds;
        }
        hardwareMicOrCam = Boolean(telemetry?.micOrCamActive);
      } catch {
        // fallback silently
      }
    }

    if (seq !== evalSeqRef.current) return;

    const now = Date.now();
    if (lastEvalNowRef.current === null) {
      lastEvalNowRef.current = now;
    }
    const rawStep = (now - lastEvalNowRef.current) / 1000;
    const elapsedStepSeconds = rawStep > 0 ? rawStep : 0;
    lastEvalNowRef.current = now;

    const currentSettings = settingsRef.current || DEFAULT_GUARDIAN_SETTINGS;
    const { isTimerActive: active, mode: currentMode } = timerStateRef.current;

    setMicOrCamActive(hardwareMicOrCam);

    const meetingActive = Boolean(
      currentSettings.meetingManualMode ||
        (currentSettings.meetingAutoDetect && hardwareMicOrCam)
    );

    const isBreakActive = active && currentMode !== 'focus';
    const smartRest = evaluateSmartRest({
      isBreakActive,
      idleSeconds,
      activeBreakSeconds: activeBreakSecondsRef.current,
      elapsedStepSeconds,
      meetingActive,
      smartRestEnabled: currentSettings.smartRestEnabled,
    });
    activeBreakSecondsRef.current = smartRest.activeBreakSeconds;
    setSmartRestEnforced(smartRest.enforceGrayscale);

    if (strictOverlayTriggeredRef.current && (!isBreakActive || !currentSettings.smartRestEnabled || meetingActive)) {
      strictOverlayTriggeredRef.current = false;
      window.electronAPI?.closeOverlay?.();
    } else if (smartRest.triggerStrictOverlay && !strictOverlayTriggeredRef.current) {
      strictOverlayTriggeredRef.current = true;
      window.electronAPI?.showOverlay?.(currentMode, 1);
    }

    const isSnoozed = colorSnoozeUntilRef.current > now;
    if (isSnoozed) {
      setColorSnoozeActive(true);
      setColorSnoozeRemainingMinutes(
        Math.max(1, Math.ceil((colorSnoozeUntilRef.current - now) / 60000))
      );
    } else if (colorSnoozeUntilRef.current > 0) {
      colorSnoozeUntilRef.current = 0;
      setColorSnoozeUntil(0);
      setColorSnoozeActive(false);
      setColorSnoozeRemainingMinutes(0);
    }

    const nextCircadian = computeCircadianState(new Date(now), currentSettings, {
      meetingActive,
      breakEnforcementGrayscale: smartRest.enforceGrayscale,
      colorSnoozed: isSnoozed,
    });
    setCircadianState(nextCircadian);

    const syncKey = `${nextCircadian.phase}|${nextCircadian.saturation}|${nextCircadian.warmth}|${nextCircadian.brightness}|${Boolean(nextCircadian.monochromeWarmth)}|${currentSettings.meetingManualMode}`;
    if (syncKey !== lastSyncKeyRef.current) {
      lastSyncKeyRef.current = syncKey;
      const matrix = buildColorMatrix(nextCircadian);
      window.electronAPI?.syncGuardianColor?.({
        ...nextCircadian,
        meetingManualMode: currentSettings.meetingManualMode,
        matrix,
      });
    }

    const sedentary = evaluateSedentaryRadar({
      isTimerActive: active,
      idleSeconds,
      passiveSeatedSeconds: passiveSeatedSecondsRef.current,
      elapsedStepSeconds,
      limitMinutes: currentSettings.sedentaryLimitMinutes,
      meetingActive,
      sedentaryRadarEnabled: currentSettings.sedentaryRadarEnabled,
    });
    passiveSeatedSecondsRef.current = sedentary.passiveSeatedSeconds;
    setSedentaryMinutes(Math.floor(sedentary.passiveSeatedSeconds / 60));

    if (sedentary.shouldRemind && now >= sedentarySnoozedUntilRef.current) {
      setSedentaryAlertVisible(true);
    } else if (!sedentary.shouldRemind) {
      setSedentaryAlertVisible(false);
    }
  }, []);

  useEffect(() => {
    const kickoff = setTimeout(() => {
      evaluateOnce();
    }, 0);
    const timer = setInterval(evaluateOnce, POLL_MS);
    return () => {
      clearTimeout(kickoff);
      clearInterval(timer);
    };
  }, [evaluateOnce, guardianSettings, isTimerActive, mode, colorSnoozeUntil]);

  const dismissSedentaryAlert = useCallback(() => {
    passiveSeatedSecondsRef.current = 0;
    sedentarySnoozedUntilRef.current = Date.now() + 15 * 60 * 1000;
    setSedentaryMinutes(0);
    setSedentaryAlertVisible(false);
  }, []);

  const meetingActive = Boolean(
    guardianSettings.meetingManualMode ||
      (guardianSettings.meetingAutoDetect && micOrCamActive)
  );

  return {
    guardianSettings,
    updateGuardianSetting,
    toggleMeetingManual,
    meetingActive,
    micOrCamActive,
    circadianState,
    colorSnoozed: colorSnoozeActive,
    colorSnoozeRemainingMinutes,
    toggleColorSnooze,
    clearColorSnooze,
    cycleNightColorMode,
    smartRestEnforced: smartRestEnforced && isTimerActive && mode !== 'focus',
    sedentaryAlertVisible: sedentaryAlertVisible && !isTimerActive,
    sedentaryMinutes,
    dismissSedentaryAlert,
    evaluateNow: evaluateOnce,
    oledDimmer: {
      enabled: oledDimmerEnabled,
      percent: guardianSettings.oledDimmerPercent,
      pureBlack: oledDimmerPureBlack,
    },
    toggleOledDimmer,
    setOledDimmerPercent,
    toggleOledPureBlack,
  };
}
