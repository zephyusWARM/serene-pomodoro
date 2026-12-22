import React, { useRef, useEffect } from 'react';
import {
  SettingsIcon,
  FocusIcon,
  ShortBreakIcon,
  LongBreakIcon,
  SparkleIcon,
  MoonDimIcon,
} from './Icons';
import {
  estimateColorTempKelvin,
  formatOledLuminanceLabel,
  formatWarmthKelvinLabel,
} from '../utils/guardian';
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
  oledDimmer,
  onToggleOledDimmer,
  onSetOledDimmerPercent,
  onToggleOledPureBlack,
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

            {guardianSettings && onUpdateGuardian && (
              <div className="ambient-settings-block">
                <div className="duration-row">
                  <span className="duration-name">白噪音音量</span>
                  <input
                    type="range"
                    aria-label="白噪音音量"
                    aria-valuetext={`${guardianSettings.ambientVolume ?? 70}%`}
                    className="duration-slider"
                    min={10}
                    max={100}
                    step={5}
                    value={guardianSettings.ambientVolume ?? 70}
                    style={{ '--pct': `${(((guardianSettings.ambientVolume ?? 70) - 10) / 90) * 100}%` }}
                    onChange={(e) => onUpdateGuardian('ambientVolume', Number(e.target.value))}
                  />
                  <span className="duration-value">{guardianSettings.ambientVolume ?? 70}%</span>
                </div>
                <ToggleRow
                  id="toggle-ambient-soften"
                  label="休息時柔化音量"
                  desc="休息階段自動降低白噪音約 45%"
                  checked={Boolean(guardianSettings.ambientBreakSoften)}
                  onToggle={(v) => onUpdateGuardian('ambientBreakSoften', v)}
                />
              </div>
            )}
          </div>

          {guardianSettings && onUpdateGuardian && (
            <div className="setting-group guardian-section">
              <div className="setting-label">
                守護與作息
                {circadianState?.label ? ` · ${circadianState.label}` : ''}
              </div>

              {oledDimmer && onToggleOledDimmer && onSetOledDimmerPercent && (
                <div className="dimmer-card">
                  <ToggleRow
                    id="toggle-oled-dimmer"
                    label="OLED 護眼調暗"
                    desc="純黑遮罩壓低發光，不影響截圖與自動化 (Ctrl+Alt+0)"
                    checked={oledDimmer.enabled}
                    onToggle={(v) => onToggleOledDimmer(v)}
                  />

                  <div className="duration-row dimmer-slider-row">
                    <span className="duration-name dimmer-name">
                      <MoonDimIcon size={14} className="duration-icon" />
                      調暗強度
                    </span>
                    <input
                      type="range"
                      aria-label="螢幕調暗強度"
                      aria-valuetext={
                        oledDimmer.pureBlack
                          ? '100% 純黑無光'
                          : `${oledDimmer.percent}%（${formatOledLuminanceLabel(oledDimmer.percent)}）`
                      }
                      className="duration-slider dimmer-slider"
                      min={10}
                      max={92}
                      step={1}
                      value={oledDimmer.percent}
                      style={{ '--pct': `${((oledDimmer.percent - 10) / (92 - 10)) * 100}%` }}
                      onChange={(e) => onSetOledDimmerPercent(Number(e.target.value), true)}
                    />
                    <span className="duration-value">
                      {oledDimmer.pureBlack ? '100%' : `${oledDimmer.percent}%`}
                    </span>
                  </div>

                  <div className="dimmer-luma-caption">
                    {oledDimmer.enabled
                      ? (oledDimmer.pureBlack
                          ? '目前：OLED 純黑無光（按 Ctrl+Alt+0 或 Ctrl+Alt+B 恢復）'
                          : `目前：${formatOledLuminanceLabel(oledDimmer.percent)}`)
                      : `預覽：${formatOledLuminanceLabel(oledDimmer.percent)}（尚未開啟）`}
                  </div>

                  <div className="dimmer-presets" role="group" aria-label="調暗快速預設">
                    {[
                      { value: 50, label: '1/5' },
                      { value: 65, label: '1/10' },
                      { value: 80, label: '極暗' },
                      { value: 90, label: '超微光' },
                    ].map(({ value, label }) => {
                      const active = oledDimmer.enabled && !oledDimmer.pureBlack && oledDimmer.percent === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          className={`dimmer-preset-btn${active ? ' active' : ''}`}
                          aria-pressed={active}
                          onClick={() => onSetOledDimmerPercent(value, true)}
                        >
                          {label}
                        </button>
                      );
                    })}
                    {onToggleOledPureBlack && (
                      <button
                        type="button"
                        className={`dimmer-preset-btn pure-black${oledDimmer.enabled && oledDimmer.pureBlack ? ' active' : ''}`}
                        aria-pressed={oledDimmer.enabled && oledDimmer.pureBlack}
                        onClick={onToggleOledPureBlack}
                        title="切換 100% OLED 純黑無光 (Ctrl+Alt+B)"
                      >
                        純黑
                      </button>
                    )}
                  </div>

                  <div className="dimmer-safety-note">
                    重啟自動恢復正常亮度 · 隨時按 Ctrl+Alt+0 立即恢復
                  </div>
                </div>
              )}

              <div className="eyecare-settings-card">
                <ToggleRow
                  id="toggle-circadian"
                  label="夜間自動護眼排程"
                  desc="無需啟動計時，依作息自動護眼"
                  checked={guardianSettings.circadianEnabled}
                  onToggle={(v) => onUpdateGuardian('circadianEnabled', v)}
                />

                <div className="eyecare-settings-group">
                  <div className="eyecare-settings-sublabel">夜間護眼色彩模式</div>
                  <div className="segmented-pills three-col" role="group" aria-label="夜間護眼色彩模式">
                    {[
                      { id: 'warm-color', label: '純濾藍光' },
                      { id: 'soft-desat', label: '柔彩減光' },
                      { id: 'grayscale', label: '漸進黑白' },
                    ].map(({ id, label }) => {
                      const active = (guardianSettings.nightColorMode || 'grayscale') === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`pill-option-btn${active ? ' active' : ''}`}
                          aria-pressed={active}
                          onClick={() => onUpdateGuardian('nightColorMode', id)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="duration-row">
                  <span className="duration-name">濾藍光色溫</span>
                  <input
                    type="range"
                    aria-label="濾藍光色溫"
                    aria-valuetext={`${guardianSettings.warmthIntensity ?? 65}%（${formatWarmthKelvinLabel(guardianSettings.warmthIntensity ?? 65)}）`}
                    className="duration-slider"
                    min={10}
                    max={100}
                    step={1}
                    value={guardianSettings.warmthIntensity ?? 65}
                    style={{ '--pct': `${(((guardianSettings.warmthIntensity ?? 65) - 10) / 90) * 100}%` }}
                    onChange={(e) => onUpdateGuardian('warmthIntensity', Number(e.target.value))}
                  />
                  <span className="duration-value">
                    {estimateColorTempKelvin((guardianSettings.warmthIntensity ?? 65) / 100)}K
                  </span>
                </div>

                <ToggleRow
                  id="toggle-always-warm"
                  label="全時立即濾藍光"
                  desc="白天也套用舒適琥珀濾藍光（保留全彩）"
                  checked={guardianSettings.alwaysWarmEnabled}
                  onToggle={(v) => onUpdateGuardian('alwaysWarmEnabled', v)}
                />

                {((guardianSettings.nightColorMode || 'grayscale') === 'grayscale' ||
                  (guardianSettings.smartRestEnabled && (guardianSettings.smartRestMode || 'grayscale') === 'grayscale')) && (
                  <ToggleRow
                    id="toggle-grayscale-warmth"
                    label="黑白模式疊加濾藍光"
                    desc="深夜黑白呈暖紙墨色，持續阻隔藍光"
                    checked={guardianSettings.grayscaleWarmthEnabled}
                    onToggle={(v) => onUpdateGuardian('grayscaleWarmthEnabled', v)}
                  />
                )}

                {guardianSettings.circadianEnabled && (
                  <div className="time-range-row three-col">
                    <label className="time-field">
                      <span className="time-field-label">開始夜間</span>
                      <input
                        type="time"
                        className="time-input"
                        aria-label="開始日落退色時間"
                        value={guardianSettings.windDownStart}
                        onChange={(e) => onUpdateGuardian('windDownStart', e.target.value)}
                      />
                    </label>
                    <label className="time-field">
                      <span className="time-field-label">
                        {(guardianSettings.nightColorMode || 'grayscale') === 'grayscale'
                          ? '強制黑白'
                          : '深夜加深'}
                      </span>
                      <input
                        type="time"
                        className="time-input"
                        aria-label="強制電腦黑白時間"
                        value={guardianSettings.grayscaleAt}
                        onChange={(e) => onUpdateGuardian('grayscaleAt', e.target.value)}
                      />
                    </label>
                    <label className="time-field">
                      <span className="time-field-label">晨間恢復</span>
                      <input
                        type="time"
                        className="time-input"
                        aria-label="晨間恢復原色時間"
                        value={guardianSettings.wakeTime}
                        onChange={(e) => onUpdateGuardian('wakeTime', e.target.value)}
                      />
                    </label>
                  </div>
                )}

                <ToggleRow
                  id="toggle-flux-warmth"
                  label="日落暖光曲線（18:00 起）"
                  desc="傍晚先柔和暖化，銜接夜間護眼時段"
                  checked={guardianSettings.fluxWarmthEnabled}
                  onToggle={(v) => onUpdateGuardian('fluxWarmthEnabled', v)}
                />
              </div>

              <ToggleRow
                id="toggle-lunch-gray"
                label={`午休護眼時段 (${guardianSettings.lunchStart}–${guardianSettings.lunchEnd})`}
                desc="依上方夜間色彩模式溫柔提醒午休"
                checked={guardianSettings.lunchGrayscaleEnabled}
                onToggle={(v) => onUpdateGuardian('lunchGrayscaleEnabled', v)}
              />

              <ToggleRow
                id="toggle-smart-rest"
                label="智慧休息監督"
                desc="休息時若持續打字滑鼠，自動提醒暫停"
                checked={guardianSettings.smartRestEnabled}
                onToggle={(v) => onUpdateGuardian('smartRestEnabled', v)}
              />

              {guardianSettings.smartRestEnabled && (
                <div className="eyecare-settings-inline-row">
                  <span className="eyecare-settings-sublabel">提醒方式</span>
                  <div className="segmented-pills two-col" role="group" aria-label="智慧休息提醒方式">
                    {[
                      { id: 'grayscale', label: '轉黑白' },
                      { id: 'warm-dim', label: '暖光微暗' },
                    ].map(({ id, label }) => {
                      const active = (guardianSettings.smartRestMode || 'grayscale') === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`pill-option-btn${active ? ' active' : ''}`}
                          aria-pressed={active}
                          onClick={() => onUpdateGuardian('smartRestMode', id)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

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

              {guardianSettings.sedentaryRadarEnabled && (
                <div className="eyecare-settings-inline-row">
                  <span className="eyecare-settings-sublabel">久坐提醒</span>
                  <div className="segmented-pills four-col" role="group" aria-label="久坐提醒時長">
                    {[30, 45, 60, 90].map((mins) => {
                      const active = guardianSettings.sedentaryLimitMinutes === mins;
                      return (
                        <button
                          key={mins}
                          type="button"
                          className={`pill-option-btn${active ? ' active' : ''}`}
                          aria-pressed={active}
                          onClick={() => onUpdateGuardian('sedentaryLimitMinutes', mins)}
                        >
                          {mins}m
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="setting-info">
            <SparkleIcon size={11} className="info-icon" />
            <span>每累積 20 分鐘專注觸發護眼遠眺 · Ctrl+Alt+N 切換護眼色彩 · 島嶼按住 Alt 穿透</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default Settings;
