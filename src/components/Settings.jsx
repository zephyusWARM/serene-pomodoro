import React, { useRef, useEffect } from 'react';
import {
  SettingsIcon,
  FocusIcon,
  ShortBreakIcon,
  LongBreakIcon,
  SparkleIcon,
} from './Icons';
import './Settings.css';

const ToggleRow = ({ id, label, desc, checked, onToggle }) => (
  <div className="guardian-toggle-row">
    <div className="guardian-toggle-copy">
      <label htmlFor={id} className="guardian-toggle-label">{label}</label>
      {desc && <span className="guardian-toggle-desc">{desc}</span>}
    </div>
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      className={`guardian-switch ${checked ? 'is-on' : ''}`}
      onClick={() => onToggle(!checked)}
    >
      <span className="guardian-switch-thumb" />
    </button>
  </div>
);

const Settings = ({
  settings,
  onUpdate,
  todayIntention,
  onOpenMorningModal,
  onOpenShutdownModal,
  guardianSettings,
  onUpdateGuardian,
  circadianState,
  meetingActive,
  micOrCamActive,
}) => {
  const [isOpen, setIsOpen] = React.useState(false);
  const panelRef = useRef(null);
  const toggleRef = useRef(null);
  const { focusDuration, shortBreakDuration, longBreakDuration } = settings;

  useEffect(() => {
    if (!isOpen) return;
    panelRef.current?.querySelector('input')?.focus();
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen]);

  // Click-outside-to-close (#6)
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };

    // Delay to avoid catching the toggle click itself
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div className="settings-container" ref={panelRef}>
      <button
        className="icon-btn settings-toggle"
        ref={toggleRef}
        onClick={() => setIsOpen(!isOpen)}
        aria-label="偏好設定"
        aria-expanded={isOpen}
        aria-controls="settings-panel"
        title="偏好設定"
      >
        <SettingsIcon size={18} />
      </button>

      {isOpen && (
        <div className="settings-panel" id="settings-panel" role="region" aria-label="偏好設定">
          <div className="settings-title">
            <span>偏好設定</span>
          </div>

          {/* Task Name (#7) */}
          <div className="setting-group">
            <label className="setting-label" htmlFor="task-name">任務名稱</label>
            <input
              id="task-name"
              type="text"
              className="task-name-input"
              value={settings.taskName || ''}
              onChange={(e) => onUpdate('taskName', e.target.value)}
              placeholder="Serene Guardian"
              maxLength={30}
            />
          </div>

          {/* Morning Intention & Evening Shutdown */}
          <div className="setting-group">
            <div className="setting-label">每日儀式</div>
            <div className="morning-settings-row">
              <span
                className="morning-settings-status"
                title={todayIntention || '尚未設定'}
              >
                {todayIntention ? todayIntention : '今日尚未設定'}
              </span>
              <div className="ritual-btn-group">
                <button
                  type="button"
                  className="morning-settings-btn"
                  onClick={() => {
                    toggleRef.current?.focus();
                    setIsOpen(false);
                    if (onOpenMorningModal) onOpenMorningModal();
                  }}
                >
                  {todayIntention ? '修改心向' : '設定心向'}
                </button>
                {onOpenShutdownModal && (
                  <button
                    type="button"
                    className="morning-settings-btn secondary"
                    onClick={() => {
                      toggleRef.current?.focus();
                      setIsOpen(false);
                      onOpenShutdownModal();
                    }}
                  >
                    收工
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="setting-group">
            <div className="setting-label">計時時長（分鐘）</div>
            {[
              {
                key: 'focusDuration',
                label: '專注時段',
                Icon: FocusIcon,
                value: focusDuration,
                min: 5,
                max: 60,
              },
              {
                key: 'shortBreakDuration',
                label: '短休息',
                Icon: ShortBreakIcon,
                value: shortBreakDuration,
                min: 1,
                max: 15,
              },
              {
                key: 'longBreakDuration',
                label: '長休息',
                Icon: LongBreakIcon,
                value: longBreakDuration,
                min: 5,
                max: 30,
              },
            ].map(({ key, label, Icon, value, min, max }) => (
              <div className="duration-row" key={key}>
                <span className="duration-name">
                  <Icon size={14} className="duration-icon" />
                  {label}
                </span>
                <input
                  type="range"
                  aria-label={label}
                  aria-valuetext={`${value} 分鐘`}
                  className="duration-slider"
                  min={min}
                  max={max}
                  value={value}
                  style={{ '--pct': `${((value - min) / (max - min)) * 100}%` }}
                  onChange={(e) => onUpdate(key, Number(e.target.value))}
                />
                <span className="duration-value">{value}m</span>
              </div>
            ))}
          </div>

          {guardianSettings && onUpdateGuardian && (
            <div className="setting-group guardian-section">
              <div className="setting-label">
                守護與作息
                {circadianState?.label ? ` · ${circadianState.label}` : ''}
              </div>

              <ToggleRow
                id="toggle-circadian"
                label="日落退色與強制黑白"
                desc="無需啟動計時，到點自動守護"
                checked={guardianSettings.circadianEnabled}
                onToggle={(v) => onUpdateGuardian('circadianEnabled', v)}
              />

              {guardianSettings.circadianEnabled && (
                <div className="time-range-row">
                  <label className="time-field">
                    <span className="time-field-label">開始退色</span>
                    <input
                      type="time"
                      className="time-input"
                      aria-label="開始日落退色時間"
                      value={guardianSettings.windDownStart}
                      onChange={(e) => onUpdateGuardian('windDownStart', e.target.value)}
                    />
                  </label>
                  <label className="time-field">
                    <span className="time-field-label">強制黑白</span>
                    <input
                      type="time"
                      className="time-input"
                      aria-label="強制電腦黑白時間"
                      value={guardianSettings.grayscaleAt}
                      onChange={(e) => onUpdateGuardian('grayscaleAt', e.target.value)}
                    />
                  </label>
                </div>
              )}

              <ToggleRow
                id="toggle-flux-warmth"
                label="內建日落暖光（取代 f.lux）"
                desc="18:00 起減藍光，黑白時保持純淨無偏黃"
                checked={guardianSettings.fluxWarmthEnabled}
                onToggle={(v) => onUpdateGuardian('fluxWarmthEnabled', v)}
              />

              <ToggleRow
                id="toggle-lunch-gray"
                label="午休黑白時段 (12:10–13:00)"
                desc="中午暫離螢幕吃飯休息"
                checked={guardianSettings.lunchGrayscaleEnabled}
                onToggle={(v) => onUpdateGuardian('lunchGrayscaleEnabled', v)}
              />

              <ToggleRow
                id="toggle-smart-rest"
                label="智慧休息監督"
                desc="休息時若持續打字滑鼠，畫面自動轉黑白"
                checked={guardianSettings.smartRestEnabled}
                onToggle={(v) => onUpdateGuardian('smartRestEnabled', v)}
              />

              <ToggleRow
                id="toggle-meeting-manual"
                label="會議勿擾模式"
                desc={
                  micOrCamActive
                    ? '偵測到麥克風／鏡頭使用中，已自動暫緩干擾'
                    : meetingActive
                      ? '會議守護已開啟'
                      : '暫緩變色與休息覆蓋窗'
                }
                checked={guardianSettings.meetingManualMode}
                onToggle={(v) => onUpdateGuardian('meetingManualMode', v)}
              />

              <ToggleRow
                id="toggle-meeting-auto"
                label="自動偵測會議（麥克風／鏡頭）"
                desc="通話時自動保護簡報畫面"
                checked={guardianSettings.meetingAutoDetect}
                onToggle={(v) => onUpdateGuardian('meetingAutoDetect', v)}
              />

              <ToggleRow
                id="toggle-sedentary-radar"
                label="無意識久坐雷達"
                desc={`未開計時連續用電腦 ${guardianSettings.sedentaryLimitMinutes} 分鐘時輕聲提醒`}
                checked={guardianSettings.sedentaryRadarEnabled}
                onToggle={(v) => onUpdateGuardian('sedentaryRadarEnabled', v)}
              />
            </div>
          )}

          <div className="setting-info">
            <SparkleIcon size={11} className="info-icon" />
            <span>每累積 20 分鐘專注觸發護眼遠眺，島嶼模式按住 Alt+Ctrl 可滑鼠穿透</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default Settings;
