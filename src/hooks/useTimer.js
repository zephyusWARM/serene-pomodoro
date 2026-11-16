import { useState, useEffect, useRef, useCallback } from 'react';
import { triggerNotification, triggerEyeReminder } from '../utils/notifications';

// Pure function — module level to avoid recreation on each render
const getDurations = (d) => ({
    focus:      (d?.focusDuration      ?? 25) * 60 * 1000,
    shortBreak: (d?.shortBreakDuration ??  5) * 60 * 1000,
    longBreak:  (d?.longBreakDuration  ?? 15) * 60 * 1000,
});

const EYE_REMINDER_THRESHOLD_MS = 20 * 60 * 1000;
const GRACE_DURATION_MS = 3 * 60 * 1000;

// Delay until the displayed mm:ss next changes (the display floors remaining time to whole
// seconds). Ticking exactly on those boundaries flips the digits on time instead of up to one
// polling interval late, and re-renders once per second instead of four times.
const msUntilNextSecond = (remaining) => (remaining % 1000) + 1;

const useTimer = (customDurations) => {
    const [mode, setMode] = useState('focus');
    const [isActive, setIsActive] = useState(false);
    const [remainingMs, setRemainingMs] = useState(() => getDurations(customDurations).focus);
    const [sessionTotalMs, setSessionTotalMs] = useState(() => getDurations(customDurations).focus);
    const [isTransitioning, setIsTransitioning] = useState(false);
    const [cycleCount, setCycleCount] = useState(0); // completed focus sessions

    // Focus-end prompt state.
    // 'none' | 'prompting' | 'resting' | 'waiting' | 'break-done'
    const [focusEndState, setFocusEndState] = useState('none');

    // 連續跳過休息次數 (漸進式提醒強度)
    const [skipCount, setSkipCount] = useState(0);
    const skipCountRef = useRef(0);

    // Cross-pomodoro cumulative focus eye-strain timer (triggers every 20m of focus until a break completes)
    const cumulativeEyeMsRef = useRef(0);
    const [cumulativeEyeMinutes, setCumulativeEyeMinutes] = useState(0);
    const lastTrackedRemainingRef = useRef(remainingMs);
    const meetingActiveRef = useRef(Boolean(customDurations?.meetingActive));
    useEffect(() => {
        meetingActiveRef.current = Boolean(customDurations?.meetingActive);
    }, [customDurations?.meetingActive]);
    const setMeetingProtected = useCallback((active) => {
        meetingActiveRef.current = Boolean(active);
    }, []);

    // One-tap +3m grace buffer (max once per focus/break cycle)
    const [graceUsedInCycle, setGraceUsedInCycle] = useState(false);
    const graceUsedInCycleRef = useRef(false);
    const isGraceFocusRef = useRef(false);
    const [isGraceSession, setIsGraceSession] = useState(false);

    // Refs for accurate time tracking
    const startTimeRef = useRef(null);
    const remainingAtStartRef = useRef(remainingMs);
    const intervalRef = useRef(null);
    const tickRef = useRef(null); // the running countdown's tick; null while not counting down
    const modeRef = useRef(mode);
    const durationsRef = useRef(getDurations(customDurations));
    const transitionTimeoutRef = useRef(null);
    const cycleCountRef = useRef(0);
    const waitTimeoutRef = useRef(null);
    
    // We use a separate ref to track the CURRENT remainingMs so effects can access it reliably
    const remRef = useRef(remainingMs);
    useEffect(() => {
        remRef.current = remainingMs;
    }, [remainingMs]);

    // Keep mode ref in sync
    useEffect(() => { modeRef.current = mode; }, [mode]);
    // Keep cycleCount ref in sync
    useEffect(() => { cycleCountRef.current = cycleCount; }, [cycleCount]);
    // Keep skipCount ref in sync
    useEffect(() => { skipCountRef.current = skipCount; }, [skipCount]);

    // Determine next mode based on current mode and cycle count
    const computeNextMode = useCallback((currentMode, currentCycleCount) => {
        if (currentMode === 'focus') {
            // After every 4th focus session, take a long break
            return (currentCycleCount + 1) % 4 === 0 ? 'longBreak' : 'shortBreak';
        }
        // After any break, go back to focus
        return 'focus';
    }, []);

    // Handle Setting Profile Duration Updates
    useEffect(() => {
        const oldDurations = durationsRef.current;
        const newDurations = getDurations(customDurations);
        durationsRef.current = newDurations;
        
        // Always read the freshly synced latest remainingMs
        const currentRem = remRef.current;

        // Did the slider for the CURRENT mode just get dragged?
        if (oldDurations[mode] !== newDurations[mode] && !isGraceFocusRef.current) {
            if (!isActive) {
                // If paused, just snap to the new total duration so they can immediately reflect their target
                setRemainingMs(newDurations[mode]);
                setSessionTotalMs(newDurations[mode]);
                lastTrackedRemainingRef.current = newDurations[mode];
            } else if (currentRem > newDurations[mode]) {
                // If running but they shrunk it below what's currently remaining, cap it immediately
                setRemainingMs(newDurations[mode]);
                setSessionTotalMs(newDurations[mode]);
                lastTrackedRemainingRef.current = newDurations[mode];
                // Re-sync the base elapsed calculation immediately so no jumps happen
                startTimeRef.current = Date.now();
                remainingAtStartRef.current = newDurations[mode];
                // Re-align the next tick to the new value's second boundaries
                if (tickRef.current) {
                    clearTimeout(intervalRef.current);
                    intervalRef.current = setTimeout(tickRef.current, msUntilNextSecond(newDurations[mode]));
                }
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [customDurations?.focusDuration, customDurations?.shortBreakDuration, customDurations?.longBreakDuration]);

    // Auto-transition: switch mode and auto-start after a brief pause
    // Used for break→focus transitions (auto) and after rest overlay completes
    const autoTransition = useCallback((fromMode) => {
        setIsTransitioning(true);

        // Clear any existing transition timeout
        if (transitionTimeoutRef.current) {
            clearTimeout(transitionTimeoutRef.current);
        }

        transitionTimeoutRef.current = setTimeout(() => {
            const currentCycle = cycleCountRef.current;
            const nextMode = computeNextMode(fromMode, currentCycle);

            // If we just finished a focus session, increment the cycle count
            if (fromMode === 'focus') {
                setCycleCount(prev => prev + 1);
            }

            const nextDuration = durationsRef.current[nextMode];
            setMode(nextMode);
            setRemainingMs(nextDuration);
            setSessionTotalMs(nextDuration);
            lastTrackedRemainingRef.current = nextDuration;
            setIsTransitioning(false);
            setIsActive(true); // Auto-start the next timer
        }, 3000); // 3-second transition buffer
    }, [computeNextMode]);

    // Core timer loop — real-clock based to avoid drift
    useEffect(() => {
        if (isActive) {
            startTimeRef.current = Date.now();
            remainingAtStartRef.current = remainingMs;
            lastTrackedRemainingRef.current = remainingMs;

            const tick = () => {
                const elapsed = Date.now() - startTimeRef.current;
                const newRemaining = remainingAtStartRef.current - elapsed;
                const currentMode = modeRef.current;

                // Accumulate cross-pomodoro eye-focus time
                if (currentMode === 'focus') {
                    const trackedDelta = Math.max(
                        0,
                        lastTrackedRemainingRef.current - Math.max(0, newRemaining)
                    );
                    lastTrackedRemainingRef.current = Math.max(0, newRemaining);
                    cumulativeEyeMsRef.current += trackedDelta;
                }

                if (newRemaining <= 0) {
                    intervalRef.current = null;
                    tickRef.current = null;

                    if (currentMode === 'focus') {
                        const wasGraceFocus = isGraceFocusRef.current;
                        if (wasGraceFocus) {
                            isGraceFocusRef.current = false;
                            setIsGraceSession(false);
                        } else {
                            window.dispatchEvent(new Event('focus-session-completed'));
                            triggerNotification('focus');
                        }

                        // Increment cycle count only for real focus sessions
                        const nextCycle = wasGraceFocus ? cycleCountRef.current : cycleCountRef.current + 1;
                        if (!wasGraceFocus) {
                            setCycleCount(nextCycle);
                            cycleCountRef.current = nextCycle;
                        }

                        setCumulativeEyeMinutes(Math.floor(cumulativeEyeMsRef.current / 60000));

                        // Auto-switch to break
                        const nextMode = computeNextMode('focus', nextCycle - 1);
                        const breakDuration = durationsRef.current[nextMode];

                        setMode(nextMode);
                        modeRef.current = nextMode;
                        setRemainingMs(breakDuration);
                        remRef.current = breakDuration;
                        setSessionTotalMs(breakDuration);
                        lastTrackedRemainingRef.current = breakDuration;
                        setFocusEndState('none');

                        // Immediately trigger desktop screen perimeter gradient glow
                        if (window.electronAPI?.startBreakGlow) {
                            window.electronAPI.startBreakGlow({ mode: nextMode, durationMs: breakDuration });
                        }

                        // Auto-start counting down the break!
                        setIsActive(true);
                    } else {
                        // Break ended → eyes rested, reset cumulative eye timer & grace lock
                        cumulativeEyeMsRef.current = 0;
                        setCumulativeEyeMinutes(0);
                        graceUsedInCycleRef.current = false;
                        setGraceUsedInCycle(false);
                        isGraceFocusRef.current = false;
                        setIsGraceSession(false);

                        setRemainingMs(0);
                        remRef.current = 0;
                        setIsActive(false);

                        // Close break glow and alert main window
                        if (window.electronAPI?.stopBreakGlow) {
                            window.electronAPI.stopBreakGlow();
                        }
                        if (window.electronAPI?.notifyBreakCompleted) {
                            window.electronAPI.notifyBreakCompleted();
                        }

                        triggerNotification(currentMode);

                        // Strictly wait for user to return and click continue
                        setFocusEndState('break-done');
                    }
                } else {
                    setRemainingMs(newRemaining);
                    remRef.current = newRemaining;
                    intervalRef.current = setTimeout(tick, msUntilNextSecond(newRemaining));

                    if (currentMode === 'focus') {
                        if (cumulativeEyeMsRef.current >= EYE_REMINDER_THRESHOLD_MS) {
                            cumulativeEyeMsRef.current %= EYE_REMINDER_THRESHOLD_MS;
                            if (!meetingActiveRef.current) {
                                triggerEyeReminder();
                            }
                        }
                        setCumulativeEyeMinutes(Math.floor(cumulativeEyeMsRef.current / 60000));
                    }
                }
            };

            tickRef.current = tick;
            intervalRef.current = setTimeout(tick, msUntilNextSecond(remainingMs));
        }

        return () => {
            tickRef.current = null;
            if (intervalRef.current) clearTimeout(intervalRef.current);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isActive, mode, isGraceSession, computeNextMode]);

    // Sleep-jump guard: detect when system wakes from sleep during active timing.
    // If a large time gap occurred (>30s) while the page was hidden, pause instead
    // of letting the timer auto-complete with a huge jump.
    useEffect(() => {
        if (window.electronAPI?.isElectron) return;
        let lastTickTime = Date.now();
        const SLEEP_THRESHOLD_MS = 30 * 1000; // 30 seconds

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible' && isActive) {
                const now = Date.now();
                const gap = now - lastTickTime;
                if (gap > SLEEP_THRESHOLD_MS) {
                    // Large time gap detected — likely woke from sleep.
                    // Preserve the last observed countdown instead of deducting sleep time.
                    setIsActive(false);
                    setRemainingMs(remRef.current);
                }
            }
            lastTickTime = Date.now();
        };

        // Also keep lastTickTime updated periodically while visible
        const tickInterval = setInterval(() => { lastTickTime = Date.now(); }, 5000);

        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            clearInterval(tickInterval);
        };
    }, [isActive]);

    // Electron tells us about real suspend/resume independently of page visibility.
    // Keep the last observed countdown; sleep must not count as completed focus.
    useEffect(() => {
        const pauseForSleep = () => {
            if (!isActive) return;
            clearTimeout(intervalRef.current);
            setIsActive(false);
            setRemainingMs(remRef.current);
            window.electronAPI?.stopBreakGlow?.();
        };
        const cleanupSuspend = window.electronAPI?.onSystemSuspended?.(pauseForSleep);
        const cleanupResume = window.electronAPI?.onSystemResumed?.(pauseForSleep);
        return () => {
            cleanupSuspend?.();
            cleanupResume?.();
        };
    }, [isActive]);

    // Cleanup timeouts on unmount
    useEffect(() => {
        return () => {
            if (transitionTimeoutRef.current) {
                clearTimeout(transitionTimeoutRef.current);
            }
            if (waitTimeoutRef.current) {
                clearTimeout(waitTimeoutRef.current);
            }
        };
    }, []);

    // Track when rest started for wall-clock guard
    const restStartTimeRef = useRef(null);

    // User chose "開始休息" → show rest overlay
    const handleChooseRest = useCallback(() => {
        setFocusEndState('resting');
        restStartTimeRef.current = Date.now();
        setSkipCount(0); // 選擇休息時重置跳過計數
    }, []);

    // Rest overlay completed (10s elapsed) → transition to break
    const handleRestComplete = useCallback(() => {
        setFocusEndState('none');
        restStartTimeRef.current = null;
        autoTransition('focus');
    }, [autoTransition]);

    // visibilitychange guard for web fallback (non-Electron):
    // If the page was hidden (sleep/minimize) and the rest duration has passed,
    // auto-complete the rest when the page becomes visible again.
    useEffect(() => {
        const REST_DURATION_MS = 10000; // Must match RestOverlay's 10s countdown

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible' && focusEndState === 'resting') {
                const startTime = restStartTimeRef.current;
                if (startTime && (Date.now() - startTime) >= REST_DURATION_MS) {
                    handleRestComplete();
                }
            }
        };

        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }, [focusEndState, handleRestComplete]);

    // User chose "再等一分鐘" → dismiss, re-prompt after 60s
    const handleChooseWait = useCallback(() => {
        setFocusEndState('waiting');
        setSkipCount(prev => prev + 1); // 記錄跳過次數

        // Clear any existing wait timeout
        if (waitTimeoutRef.current) {
            clearTimeout(waitTimeoutRef.current);
        }

        waitTimeoutRef.current = setTimeout(() => {
            setFocusEndState('prompting');
            // Also re-trigger Electron overlay if in Electron
            if (window.electronAPI?.showOverlay) {
                window.electronAPI.showOverlay(modeRef.current, skipCountRef.current);
            }
        }, 60 * 1000); // 1 minute
    }, []);

    // User manually starts next focus after break is done
    const handleBreakDoneStart = useCallback(() => {
        cumulativeEyeMsRef.current = 0;
        setCumulativeEyeMinutes(0);
        graceUsedInCycleRef.current = false;
        setGraceUsedInCycle(false);
        isGraceFocusRef.current = false;
        setIsGraceSession(false);
        setFocusEndState('none');
        if (window.electronAPI?.stopBreakGlow) {
            window.electronAPI.stopBreakGlow();
        }
        const nextMode = 'focus';
        setMode(nextMode);
        modeRef.current = nextMode;
        const focusDuration = durationsRef.current[nextMode];
        setRemainingMs(focusDuration);
        remRef.current = focusDuration;
        setSessionTotalMs(focusDuration);
        lastTrackedRemainingRef.current = focusDuration;
        setIsActive(true);
    }, []);

    // Dismiss focus-end flow (for manual controls)
    const dismissFocusEnd = useCallback(() => {
        setFocusEndState('none');
        if (waitTimeoutRef.current) {
            clearTimeout(waitTimeoutRef.current);
        }
    }, []);

    const minutes = Math.floor(remainingMs / 60000);
    const seconds = Math.floor((remainingMs % 60000) / 1000);

    const totalDuration = sessionTotalMs;
    // Clamp progress between 0 and 100 for safety under heavy rendering
    const progress = totalDuration > 0
        ? Math.min(100, Math.max(0, ((totalDuration - remainingMs) / totalDuration) * 100))
        : 0;

    const canUseGrace = !graceUsedInCycle && isActive && (
        (mode === 'focus' && remainingMs <= GRACE_DURATION_MS && remainingMs > 0) ||
        (mode !== 'focus' && cycleCount > 0 && (totalDuration - remainingMs) <= 60 * 1000)
    );

    const extendGraceThreeMinutes = useCallback(() => {
        if (graceUsedInCycleRef.current) return false;
        graceUsedInCycleRef.current = true;
        setGraceUsedInCycle(true);

        if (modeRef.current === 'focus') {
            const exact = tickRef.current
                ? Math.max(0, remainingAtStartRef.current - (Date.now() - startTimeRef.current))
                : remRef.current;
            const extended = exact + GRACE_DURATION_MS;
            startTimeRef.current = Date.now();
            remainingAtStartRef.current = extended;
            lastTrackedRemainingRef.current = extended;
            setRemainingMs(extended);
            remRef.current = extended;
            setSessionTotalMs((prev) => Math.max(prev + GRACE_DURATION_MS, extended));
            if (tickRef.current) {
                clearTimeout(intervalRef.current);
                intervalRef.current = setTimeout(tickRef.current, msUntilNextSecond(extended));
            }
            return true;
        }

        // Currently in early break -> pause break glow and run a 3-minute grace focus without double-counting stats
        if (window.electronAPI?.stopBreakGlow) {
            window.electronAPI.stopBreakGlow();
        }
        isGraceFocusRef.current = true;
        setIsGraceSession(true);
        setFocusEndState('none');
        setMode('focus');
        modeRef.current = 'focus';
        setRemainingMs(GRACE_DURATION_MS);
        remRef.current = GRACE_DURATION_MS;
        setSessionTotalMs(GRACE_DURATION_MS);
        lastTrackedRemainingRef.current = GRACE_DURATION_MS;
        setIsActive(true);
        return true;
    }, []);

    const startTimer  = useCallback(() => {
        if (focusEndState === 'break-done') {
            handleBreakDoneStart();
            return;
        }
        // Cancel any ongoing transition if user manually starts
        if (transitionTimeoutRef.current) {
            clearTimeout(transitionTimeoutRef.current);
            setIsTransitioning(false);
        }
        // Cancel any focus-end prompt/wait
        dismissFocusEnd();
        setIsActive(true);
        // If starting in a break mode, open break glow window
        if (modeRef.current !== 'focus' && window.electronAPI?.startBreakGlow) {
            window.electronAPI.startBreakGlow({ mode: modeRef.current, durationMs: remRef.current });
        }
    }, [dismissFocusEnd, focusEndState, handleBreakDoneStart]);

    const pauseTimer  = useCallback(() => {
        // Cancel any ongoing transition if user pauses
        if (transitionTimeoutRef.current) {
            clearTimeout(transitionTimeoutRef.current);
            setIsTransitioning(false);
        }
        // Keep the exact remaining time (ticks only land on displayed-second boundaries), so pausing
        // never gives time back and the ring does not step backwards.
        if (tickRef.current) {
            const exact = remainingAtStartRef.current - (Date.now() - startTimeRef.current);
            if (modeRef.current === 'focus') {
                const delta = Math.max(0, lastTrackedRemainingRef.current - Math.max(0, exact));
                cumulativeEyeMsRef.current += delta;
                lastTrackedRemainingRef.current = Math.max(0, exact);
                setCumulativeEyeMinutes(Math.floor(cumulativeEyeMsRef.current / 60000));
            }
            if (exact > 0) {
                setRemainingMs(exact);
                remRef.current = exact;
            }
        }
        setIsActive(false);
        window.electronAPI?.stopBreakGlow?.();
    }, []);

    const resetTimer  = useCallback(() => {
        cumulativeEyeMsRef.current = 0;
        setCumulativeEyeMinutes(0);
        graceUsedInCycleRef.current = false;
        setGraceUsedInCycle(false);
        isGraceFocusRef.current = false;
        setIsGraceSession(false);
        // Cancel any ongoing transition
        if (transitionTimeoutRef.current) {
            clearTimeout(transitionTimeoutRef.current);
            setIsTransitioning(false);
        }
        // Cancel any focus-end prompt/wait
        dismissFocusEnd();
        setIsActive(false);
        const resetDuration = durationsRef.current[mode];
        setRemainingMs(resetDuration);
        remRef.current = resetDuration;
        setSessionTotalMs(resetDuration);
        lastTrackedRemainingRef.current = resetDuration;
        // Stop break glow if resetting
        if (window.electronAPI?.stopBreakGlow) {
            window.electronAPI.stopBreakGlow();
        }
    }, [mode, dismissFocusEnd]);

    const changeMode = useCallback((newMode) => {
        isGraceFocusRef.current = false;
        setIsGraceSession(false);
        // Cancel any ongoing transition
        if (transitionTimeoutRef.current) {
            clearTimeout(transitionTimeoutRef.current);
            setIsTransitioning(false);
        }
        // Cancel any focus-end prompt/wait
        dismissFocusEnd();
        setMode(newMode);
        modeRef.current = newMode;
        setIsActive(false);
        const newDuration = durationsRef.current[newMode];
        setRemainingMs(newDuration);
        remRef.current = newDuration;
        setSessionTotalMs(newDuration);
        lastTrackedRemainingRef.current = newDuration;
        // Stop break glow if switching modes manually
        if (window.electronAPI?.stopBreakGlow) {
            window.electronAPI.stopBreakGlow();
        }
    }, [dismissFocusEnd]);

    return {
        minutes, seconds, isActive, mode, progress,
        startTimer, pauseTimer, resetTimer, changeMode,
        isTransitioning, cycleCount,
        totalDuration, remainingMs,
        // Focus-end prompt state & handlers
        focusEndState,
        handleChooseRest,
        handleChooseWait,
        handleRestComplete,
        handleBreakDoneStart,
        // 漸進式提醒與新守護機制
        skipCount,
        cumulativeEyeMinutes,
        canUseGrace,
        graceUsedInCycle,
        isGraceSession,
        extendGraceThreeMinutes,
        setMeetingProtected,
    };
};

export default useTimer;
