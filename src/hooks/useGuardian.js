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

  const settingsRef = useRef(guardianSettings);
  useEffect(() => {
    settingsRef.current = guardianSettings;
    try {
      localStorage.setItem(GUARDIAN_SETTINGS_KEY, JSON.stringify(guardianSettings));
    } catch {
      // ignore storage errors
    }
  }, [guardianSettings]);

  const updateGuardianSetting = useCallback((key, value) => {
    setGuardianSettings((prev) => normalizeGuardianSettings({ ...prev, [key]: value }));
  }, []);

  const toggleMeetingManual = useCallback(() => {
    setGuardianSettings((prev) =>
      normalizeGuardianSettings({ ...prev, meetingManualMode: !prev.meetingManualMode })
    );
  }, []);

  const timerStateRef = useRef({ isTimerActive, mode });
  const activeBreakSecondsRef = useRef(0);
  const passiveSeatedSecondsRef = useRef(0);
  const strictOverlayTriggeredRef = useRef(false);
  const sedentarySnoozedUntilRef = useRef(0);
  const lastEvalNowRef = useRef(null);
  const lastSyncKeyRef = useRef('');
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
    const now = Date.now();
    if (lastEvalNowRef.current === null) {
      lastEvalNowRef.current = now;
    }
    const rawStep = (now - lastEvalNowRef.current) / 1000;
    const elapsedStepSeconds = rawStep > 0 ? rawStep : 0;
    lastEvalNowRef.current = now;

    const currentSettings = settingsRef.current || DEFAULT_GUARDIAN_SETTINGS;
    const { isTimerActive: active, mode: currentMode } = timerStateRef.current;

    const lastBrowserActivity = browserLastActivityRef.current ?? now;
    let idleSeconds = Math.max(0, (now - lastBrowserActivity) / 1000);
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

    const nextCircadian = computeCircadianState(new Date(now), currentSettings, {
      meetingActive,
      breakEnforcementGrayscale: smartRest.enforceGrayscale,
    });
    setCircadianState(nextCircadian);

    const syncKey = `${nextCircadian.phase}|${nextCircadian.saturation}|${nextCircadian.warmth}|${nextCircadian.brightness}|${currentSettings.meetingManualMode}`;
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
    } else if (!sedentary.shouldRemind && sedentary.passiveSeatedSeconds === 0) {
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
  }, [evaluateOnce, guardianSettings, isTimerActive, mode]);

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
    smartRestEnforced: smartRestEnforced && isTimerActive && mode !== 'focus',
    sedentaryAlertVisible: sedentaryAlertVisible && !isTimerActive,
    sedentaryMinutes,
    dismissSedentaryAlert,
    evaluateNow: evaluateOnce,
  };
}
