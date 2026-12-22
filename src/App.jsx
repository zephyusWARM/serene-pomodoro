import React, { useCallback, useEffect, useRef, useState } from 'react';
import Timer from './components/Timer';
import Controls from './components/Controls';
import Settings from './components/Settings';
import AmbientPlayer from './components/AmbientPlayer';
import FocusEndPrompt from './components/FocusEndPrompt';
import RestOverlay from './components/RestOverlay';
import MorningIntentionModal from './components/MorningIntentionModal';
import EveningShutdownModal from './components/EveningShutdownModal';
import CompactBar from './components/CompactBar';
import TodaySheet from './components/TodaySheet';
import EyeCareSheet from './components/EyeCareSheet';
import useTimer from './hooks/useTimer';
import useSettings from './hooks/useSettings';
import useStats from './hooks/useStats';
import useMorningIntention from './hooks/useMorningIntention';
import useGuardian from './hooks/useGuardian';
import useDialogFocus from './hooks/useDialogFocus';
import { requestNotificationPermission } from './utils/notifications';
import './App.css';

import {
  MuteIcon,
  RainIcon,
  ForestIcon,
  CafeIcon,
  MiniEqualizer,
  FocusIcon,
  ShortBreakIcon,
  LongBreakIcon,
  SparkleIcon,
  TrayIcon,
  IslandIcon,
  ShieldIcon,
  MoonDimIcon,
  EyeIcon,
} from './components/Icons';

const AMBIENT_ITEMS = [
  { key: 'none', label: '靜音', Icon: MuteIcon },
  { key: 'rain', label: '雨聲', Icon: RainIcon },
  { key: 'forest', label: '森林', Icon: ForestIcon },
  { key: 'cafe', label: '咖啡館', Icon: CafeIcon },
];

const TRANSITION_CONFIG = {
  focus:      { text: '即將開始專注...', Icon: FocusIcon },
  shortBreak: { text: '做得好！即將進入休息...', Icon: ShortBreakIcon },
  longBreak:  { text: '太棒了！進入長休息...', Icon: LongBreakIcon },
};

// More dots than this stop being glanceable (and overflow the widget); the count says the rest.
const MAX_DOTS = 16;
// The window resize happens between a short fade-out and fade-in so the swap never shows a clipped frame.
const ISLAND_FADE_MS = 140;

function App() {
  const { settings, updateSetting } = useSettings();

  const {
    minutes, seconds, isActive, mode,
    startTimer, pauseTimer, resetTimer, changeMode,
    isTransitioning, cycleCount,
    totalDuration, remainingMs,
    // Focus-end prompt state & handlers
    focusEndState,
    handleChooseRest,
    handleChooseWait,
    handleRestComplete,
    handleBreakDoneStart,
    // Cumulative eye & +3m grace
    cumulativeEyeMinutes,
    canUseGrace,
    isGraceSession,
    extendGraceThreeMinutes,
    setMeetingProtected,
  } = useTimer(settings);

  const {
    guardianSettings,
    updateGuardianSetting,
    toggleMeetingManual,
    meetingActive,
    micOrCamActive,
    circadianState,
    colorSnoozed,
    colorSnoozeRemainingMinutes,
    toggleColorSnooze,
    clearColorSnooze,
    smartRestEnforced,
    sedentaryAlertVisible,
    sedentaryMinutes,
    dismissSedentaryAlert,
    oledDimmer,
    toggleOledDimmer,
    setOledDimmerPercent,
    toggleOledPureBlack,
  } = useGuardian({ isTimerActive: isActive, mode });

  useEffect(() => {
    setMeetingProtected(meetingActive);
  }, [meetingActive, setMeetingProtected]);

  const { todayFocusCount, recordFocusSession } = useStats();

  const {
    showModal: showMorningModal,
    todayIntention,
    saveIntention,
    dismissForToday,
    openModalManual,
  } = useMorningIntention({ isFocusActive: isActive && mode === 'focus' });

  const [showToday, setShowToday] = useState(false);
  const [showEyeCare, setShowEyeCare] = useState(false);
  const [showShutdownModal, setShowShutdownModal] = useState(false);
  const [compact, setCompact] = useState(false);
  const [switching, setSwitching] = useState(false);
  const switchingRef = useRef(false);
  const canCompact = Boolean(window.electronAPI?.setCompact);

  const breakDoneRef = useRef(null);
  useDialogFocus(breakDoneRef, focusEndState === 'break-done');

  // Island mode: collapse the widget into a capsule or expand it again. The countdown never pauses.
  const switchCompact = useCallback(async (next) => {
    if (!window.electronAPI?.setCompact || switchingRef.current) return;
    switchingRef.current = true;
    setSwitching(true);
    await new Promise((resolve) => setTimeout(resolve, ISLAND_FADE_MS));
    try {
      await window.electronAPI.setCompact(next);
      setCompact(next);
      if (next) {
        setShowToday(false);
        setShowEyeCare(false);
      }
    } finally {
      requestAnimationFrame(() => {
        setSwitching(false);
        switchingRef.current = false;
      });
    }
  }, []);

  // Anything that needs the full widget (break finished, morning intention, shutdown ritual) pulls it out of the island.
  const needsFullWidget = showMorningModal || showShutdownModal || focusEndState === 'break-done';
  useEffect(() => {
    if (compact && needsFullWidget) switchCompact(false);
  }, [compact, needsFullWidget, switchCompact]);

  // Close non-blocking bottom sheets when a break finishes so break-done owns focus and visibility
  useEffect(() => {
    if (focusEndState === 'break-done') {
      setShowToday(false);
      setShowEyeCare(false);
    }
  }, [focusEndState]);

  // Stats listener + notification permission
  useEffect(() => {
    window.addEventListener('focus-session-completed', recordFocusSession);

    // Request notification permission (browser fallback)
    if (!window.electronAPI?.isElectron) {
      requestNotificationPermission();
    }

    return () => window.removeEventListener('focus-session-completed', recordFocusSession);
  }, [recordFocusSession]);

  // Sync timer, intention and meeting status to Electron Tray
  useEffect(() => {
    if (!window.electronAPI?.updateTrayStatus) return;
    const timeText = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    window.electronAPI.updateTrayStatus({
      timeText,
      mode,
      isRunning: isActive,
      intentionText: todayIntention,
      meetingManualMode: guardianSettings.meetingManualMode,
      nightColorMode: guardianSettings.nightColorMode,
      alwaysWarmEnabled: guardianSettings.alwaysWarmEnabled,
      colorSnoozed,
      circadianLabel: circadianState?.label || '',
    });
  }, [
    minutes,
    seconds,
    mode,
    isActive,
    todayIntention,
    guardianSettings.meetingManualMode,
    guardianSettings.nightColorMode,
    guardianSettings.alwaysWarmEnabled,
    colorSnoozed,
    circadianState?.label,
  ]);

  // Sync break countdown & smart-rest warning to Electron perimeter break glow
  useEffect(() => {
    if (mode !== 'focus' && isActive && window.electronAPI?.updateBreakGlow) {
      const timeText = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
      const percent = totalDuration > 0 ? (totalDuration - remainingMs) / totalDuration : 0;
      window.electronAPI.updateBreakGlow({
        timeText,
        percent,
        mode,
        warning: smartRestEnforced,
      });
    }
  }, [minutes, seconds, mode, isActive, totalDuration, remainingMs, smartRestEnforced]);

  // Tray action listener
  useEffect(() => {
    if (!window.electronAPI?.onTrayAction) return;

    const cleanupTrayAction = window.electronAPI.onTrayAction((action) => {
      if (action === 'toggle') {
        if (isActive) {
          pauseTimer();
        } else {
          startTimer();
        }
      } else if (action === 'reset') {
        resetTimer();
      } else if (action === 'toggle-meeting') {
        toggleMeetingManual();
      }
    });

    const cleanupMorningModal = window.electronAPI.onOpenMorningModal?.(() => {
      openModalManual();
    });

    return () => {
      if (typeof cleanupTrayAction === 'function') cleanupTrayAction();
      if (typeof cleanupMorningModal === 'function') cleanupMorningModal();
    };
  }, [isActive, startTimer, pauseTimer, resetTimer, openModalManual, toggleMeetingManual]);

  // Global Keyboard Shortcuts (Space: Start/Pause/Continue, R: Reset, M: Cycle Mode, I: Island, G: +3m Grace, D: Dodge)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if ((showMorningModal || showShutdownModal || showToday || showEyeCare) && focusEndState !== 'break-done') return;
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.closest('button, a, input, textarea, select, [role="tab"], [role="dialog"]') ||
          activeEl.isContentEditable)
      ) {
        return;
      }

      // If waiting for user to return after break, Space or Enter triggers "繼續"
      if (focusEndState === 'break-done') {
        if (e.code === 'Space' || e.code === 'Enter') {
          e.preventDefault();
          handleBreakDoneStart();
          return;
        }
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (isActive) {
          pauseTimer();
        } else {
          startTimer();
        }
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        resetTimer();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        const modes = ['focus', 'shortBreak', 'longBreak'];
        const currentIdx = modes.indexOf(mode);
        const next = modes[(currentIdx + 1) % modes.length];
        changeMode(next);
      } else if ((e.key === 'g' || e.key === 'G') && canUseGrace && !isTransitioning) {
        e.preventDefault();
        extendGraceThreeMinutes();
      } else if ((e.key === 'd' || e.key === 'D') && compact) {
        e.preventDefault();
        window.electronAPI?.dodgeIsland?.();
      } else if ((e.key === 'i' || e.key === 'I') && canCompact && !needsFullWidget && !showToday && !showEyeCare) {
        e.preventDefault();
        switchCompact(!compact);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isActive,
    mode,
    focusEndState,
    showMorningModal,
    showShutdownModal,
    handleBreakDoneStart,
    startTimer,
    pauseTimer,
    resetTimer,
    changeMode,
    canCompact,
    compact,
    needsFullWidget,
    showToday,
    showEyeCare,
    switchCompact,
    canUseGrace,
    isTransitioning,
    extendGraceThreeMinutes,
  ]);

  const handleHideToTray = () => {
    if (window.electronAPI?.hideWindow) window.electronAPI.hideWindow();
  };

  // Determine what mode we're transitioning TO
  const getNextMode = () => {
    if (mode === 'focus') {
      return (cycleCount + 1) % 4 === 0 ? 'longBreak' : 'shortBreak';
    }
    return 'focus';
  };

  // Today's focus sessions as dots, grouped in fours. They are decoration for the count beside them.
  const renderDots = () => {
    const shown = Math.min(todayFocusCount, MAX_DOTS);
    const totalSlots = Math.min(MAX_DOTS, Math.max(4, Math.ceil(todayFocusCount / 4) * 4));
    return Array.from({ length: totalSlots }).map((_, i) => (
      <span
        key={i}
        className={`progress-dot ${i < shown ? 'completed' : ''}`}
      />
    ));
  };

  const nextMode = getNextMode();
  const transitionConfig = TRANSITION_CONFIG[nextMode];

  // 0..1 across the current session; drives the slow drift of the ambient light, once per second.
  const progress = totalDuration > 0
    ? Math.min(1, Math.max(0, (totalDuration - remainingMs) / totalDuration))
    : 0;

  let guardianHint = '';
  if (mode === 'focus') {
    if (isGraceSession) {
      guardianHint = '收尾緩衝 3 分鐘';
    } else if (meetingActive) {
      guardianHint = micOrCamActive ? '麥克風使用中 · 會議守護' : '會議守護中 · 已暫緩干擾';
    } else if (circadianState.phase !== 'day') {
      guardianHint = circadianState.label;
    } else if (cumulativeEyeMinutes > 0) {
      guardianHint = `用眼累積 ${cumulativeEyeMinutes}/20m`;
    }
  }

  const eyeCareQuickLabel = colorSnoozed
    ? '原色'
    : guardianSettings.alwaysWarmEnabled
      ? '濾藍光'
      : guardianSettings.nightColorMode === 'warm-color'
        ? '暖光'
        : guardianSettings.nightColorMode === 'soft-desat'
          ? '柔彩'
          : '黑白';
  const eyeCareQuickActive =
    circadianState.phase !== 'day' && circadianState.phase !== 'color-snoozed';

  return (
    <div
      className="app"
      data-mode={mode}
      data-compact={compact ? 'true' : 'false'}
      data-switching={switching ? 'true' : 'false'}
      data-circadian-phase={circadianState.phase}
      style={{ '--progress': progress.toFixed(4) }}
    >
      {/* ── Ambient colour field: one scene of light per mode, crossfaded (drawn in CSS) ── */}
      <div className="app-bg app-bg-focus" />
      <div className="app-bg app-bg-break" />
      <div className="app-bg app-bg-long" />

      {/* ── Ambient Audio ── */}
      <AmbientPlayer
        sound={settings.ambientSound}
        volume={(guardianSettings.ambientVolume ?? 70) / 100}
        soften={Boolean(guardianSettings.ambientBreakSoften && mode !== 'focus' && isActive)}
      />

      {/* ── Transition Overlay ── */}
      {isTransitioning && (
        <div className="transition-overlay">
          <div className="transition-content">
            <transitionConfig.Icon size={30} className="transition-icon-svg" />
            <div className="transition-text">{transitionConfig.text}</div>
            <div className="transition-dots" aria-hidden="true">
              <span className="t-dot" />
              <span className="t-dot" />
              <span className="t-dot" />
            </div>
          </div>
        </div>
      )}

      {/* ── Focus End Prompt (Web Fallback) ── */}
      {!window.electronAPI?.isElectron && (
        <FocusEndPrompt
          visible={focusEndState === 'prompting'}
          onRest={handleChooseRest}
          onWait={handleChooseWait}
        />
      )}

      {/* ── Rest Overlay (Web Fallback) ── */}
      {!window.electronAPI?.isElectron && (
        <RestOverlay
          visible={focusEndState === 'resting'}
          onComplete={handleRestComplete}
        />
      )}

      {/* ── Break Done Overlay ── */}
      {focusEndState === 'break-done' && (
        <div className="break-done-overlay" ref={breakDoneRef} role="dialog" aria-modal="true" aria-labelledby="break-done-title" tabIndex={-1}>
          <div className="break-done-content">
            <SparkleIcon size={34} className="break-done-sparkle" />
            <h2 className="break-done-title" id="break-done-title">休息結束！</h2>
            <p className="break-done-text">身心充飽電，準備好請點擊繼續</p>
            <button
              className="break-done-btn"
              onClick={handleBreakDoneStart}
              title="點擊開始下一段專注 (快捷鍵 Space 或 Enter)"
            >
              繼續 · 開始專注
            </button>
          </div>
        </div>
      )}

      {/* ── Web Fallback Break Glow (for browser mode) ── */}
      {!window.electronAPI?.isElectron && mode !== 'focus' && isActive && (
        <div className="web-break-glow" />
      )}

      {/* ── Morning Intention Modal ── */}
      <MorningIntentionModal
        visible={showMorningModal && focusEndState !== 'break-done'}
        currentIntention={todayIntention}
        onSave={saveIntention}
        onDismiss={dismissForToday}
      />

      {/* ── Evening Shutdown Ritual Modal ── */}
      <EveningShutdownModal
        visible={showShutdownModal && focusEndState !== 'break-done'}
        todayIntention={todayIntention}
        todayCount={todayFocusCount}
        onClose={() => setShowShutdownModal(false)}
      />

      {/* ── Today / this week ── */}
      <TodaySheet
        visible={showToday && !compact && focusEndState !== 'break-done'}
        todayCount={todayFocusCount}
        focusDuration={settings.focusDuration}
        onClose={() => setShowToday(false)}
        onOpenShutdown={() => setShowShutdownModal(true)}
      />

      {/* ── Night Eye-Care & Blue-Light Control Center ── */}
      <EyeCareSheet
        visible={showEyeCare && !compact && focusEndState !== 'break-done'}
        guardianSettings={guardianSettings}
        onUpdateGuardian={updateGuardianSetting}
        circadianState={circadianState}
        colorSnoozed={colorSnoozed}
        colorSnoozeRemainingMinutes={colorSnoozeRemainingMinutes}
        onToggleColorSnooze={toggleColorSnooze}
        onClearColorSnooze={clearColorSnooze}
        oledDimmer={oledDimmer}
        onToggleOledDimmer={toggleOledDimmer}
        onSetOledDimmerPercent={setOledDimmerPercent}
        onToggleOledPureBlack={toggleOledPureBlack}
        onClose={() => setShowEyeCare(false)}
      />

      {compact ? (
        /* ── Island: the whole widget as one capsule ── */
        <CompactBar
          minutes={minutes}
          seconds={seconds}
          mode={mode}
          isActive={isActive}
          progress={progress}
          isTransitioning={isTransitioning}
          circadianState={circadianState}
          meetingActive={meetingActive}
          onToggle={isActive ? pauseTimer : startTimer}
          onExpand={() => switchCompact(false)}
          onDodge={() => window.electronAPI?.dodgeIsland?.()}
        />
      ) : (
        /* ── Content layer ── */
        <div className="app-content" inert={showMorningModal || showShutdownModal || focusEndState === 'break-done' || showToday || showEyeCare}>

          {/* Title Bar */}
          <div className="title-bar">
            <div className="title-side">
              <Settings
                settings={settings}
                onUpdate={updateSetting}
                todayIntention={todayIntention}
                onOpenMorningModal={openModalManual}
                onOpenShutdownModal={() => setShowShutdownModal(true)}
                guardianSettings={guardianSettings}
                onUpdateGuardian={updateGuardianSetting}
                circadianState={circadianState}
                meetingActive={meetingActive}
                micOrCamActive={micOrCamActive}
                oledDimmer={oledDimmer}
                onToggleOledDimmer={toggleOledDimmer}
                onSetOledDimmerPercent={setOledDimmerPercent}
                onToggleOledPureBlack={toggleOledPureBlack}
              />
              <button
                type="button"
                className={`icon-btn meeting-shield-btn${meetingActive ? ' active' : ''}`}
                onClick={toggleMeetingManual}
                aria-pressed={meetingActive}
                aria-label="會議勿擾模式"
                title={meetingActive ? '會議守護中：點擊關閉勿擾' : '開啟會議勿擾（暫緩變色與干擾）'}
              >
                <ShieldIcon size={16} />
              </button>
            </div>
            <div className="title-center">
              <p className="app-title">{settings.taskName || 'Serene Guardian'}</p>
              {todayIntention ? (
                <button
                  className="morning-intention-badge"
                  onClick={openModalManual}
                  title="點擊回顧或修改今日心向"
                >
                  <SparkleIcon size={11} className="badge-sparkle-icon" />
                  <span className="badge-text">{todayIntention}</span>
                </button>
              ) : (
                <button
                  className="morning-intention-badge empty"
                  onClick={openModalManual}
                  title="點擊設定今日心向"
                >
                  <SparkleIcon size={11} className="badge-sparkle-icon" />
                  <span className="badge-text">今日心向</span>
                </button>
              )}
            </div>
            <div className="title-side title-side-end">
              {canCompact && (
                <button
                  className="icon-btn island-btn"
                  onClick={() => switchCompact(true)}
                  aria-label="收合成島嶼"
                  title="收合成島嶼 (快捷鍵 I)"
                >
                  <IslandIcon size={18} />
                </button>
              )}
              {window.electronAPI?.isElectron ? (
                <button
                  className="icon-btn tray-hide-btn"
                  onClick={handleHideToTray}
                  aria-label="隱藏至系統列"
                  title="隱藏至系統列"
                >
                  <TrayIcon size={16} />
                </button>
              ) : (
                <div className="tray-placeholder" />
              )}
            </div>
          </div>

          {/* Center Timer */}
          <div className="timer-stage">
            <Timer
              minutes={minutes}
              seconds={seconds}
              mode={mode}
              isActive={isActive}
              totalDuration={totalDuration}
              remainingMs={remainingMs}
              guardianHint={guardianHint}
            />
            {canUseGrace && !isTransitioning && focusEndState === 'none' && (
              <button
                type="button"
                className="grace-extend-btn"
                onClick={extendGraceThreeMinutes}
                title="延長 3 分鐘收尾（每輪限一次，快捷鍵 G）"
              >
                +3 分鐘收尾
              </button>
            )}
          </div>

          {/* Bottom Controls */}
          <Controls
            isActive={isActive}
            onStart={startTimer}
            onPause={pauseTimer}
            onReset={resetTimer}
            mode={mode}
            onModeChange={changeMode}
            cycleCount={cycleCount}
            isTransitioning={isTransitioning}
          />

          {/* Ambient sounds: the selected one opens into a pill, the rest stay icons */}
          <div className="ambient-bar" role="toolbar" aria-label="環境白噪音">
            {AMBIENT_ITEMS.map(({ key, label, Icon }) => {
              const isSelected = settings.ambientSound === key;
              const isPlaying = isSelected && key !== 'none';
              return (
                <button
                  key={key}
                  className={`ambient-btn${isSelected ? ' active' : ''}`}
                  data-sound={key}
                  onClick={() => updateSetting('ambientSound', key)}
                  aria-pressed={isSelected}
                  title={`環境白噪音：${label}${isPlaying ? ' (播放中)' : ''}`}
                >
                  <Icon size={16} className="ambient-icon" />
                  <span className="ambient-label">{label}</span>
                  {isPlaying && <MiniEqualizer />}
                </button>
              );
            })}
          </div>

          {/* Bottom bar: today progress + eye-care control + 1-click OLED dimmer */}
          <div className="bottom-bar">
            <button
              className="today-btn"
              onClick={() => setShowToday(true)}
              aria-haspopup="dialog"
              aria-label={`今日專注 ${todayFocusCount} 段，查看本週`}
              title="查看本週專注"
            >
              <span className="progress-dots-container" aria-hidden="true">
                {renderDots()}
              </span>
              <span className="today-count" aria-hidden="true">今日 {todayFocusCount}</span>
            </button>

            <button
              type="button"
              className={`eyecare-quick-btn${eyeCareQuickActive ? ' active' : ''}`}
              onClick={() => setShowEyeCare(true)}
              aria-haspopup="dialog"
              aria-label={`開啟護眼與濾藍光控制中心（目前：${eyeCareQuickLabel}）`}
              title={`夜間護眼：${circadianState.label}（點擊切換黑白／濾藍光，快捷鍵 Ctrl+Alt+N）`}
            >
              <EyeIcon size={13} className="eyecare-quick-icon" />
              <span>{eyeCareQuickLabel}</span>
            </button>

            <button
              type="button"
              className={`dimmer-quick-btn${oledDimmer.enabled ? ' active' : ''}`}
              onClick={() => toggleOledDimmer()}
              aria-pressed={oledDimmer.enabled}
              aria-label="一鍵切換 OLED 螢幕調暗"
              title="一鍵切換 OLED 螢幕調暗 (快捷鍵 Ctrl+Alt+0)"
            >
              <MoonDimIcon size={13} className="dimmer-quick-icon" />
              <span>
                {oledDimmer.enabled
                  ? (oledDimmer.pureBlack ? '純黑' : `${oledDimmer.percent}%`)
                  : '調暗'}
              </span>
            </button>
          </div>

          {/* Passive Sedentary Radar Banner */}
          {sedentaryAlertVisible && !isActive && (
            <div className="sedentary-banner" role="status" aria-live="polite">
              <div className="sedentary-copy">
                已連續用電腦 {Math.max(guardianSettings.sedentaryLimitMinutes, sedentaryMinutes)} 分鐘，起身活動一下？
              </div>
              <div className="sedentary-actions">
                <button
                  type="button"
                  className="sedentary-btn primary"
                  onClick={() => {
                    dismissSedentaryAlert();
                    startTimer();
                  }}
                >
                  開始專注
                </button>
                <button
                  type="button"
                  className="sedentary-btn"
                  onClick={dismissSedentaryAlert}
                >
                  知道了
                </button>
              </div>
            </div>
          )}

        </div>
      )}
    </div>
  );
}

export default App;
