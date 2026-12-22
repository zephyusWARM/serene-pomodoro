import React, { useEffect, useRef } from 'react';
import useDialogFocus from '../hooks/useDialogFocus';
import {
  estimateColorTempKelvin,
  formatOledLuminanceLabel,
  formatWarmthKelvinLabel,
} from '../utils/guardian';
import { CloseIcon, MoonDimIcon } from './Icons';
import './EyeCareSheet.css';

const NIGHT_MODES = [
  {
    id: 'warm-color',
    label: '純濾藍光',
    desc: '保留全彩',
  },
  {
    id: 'soft-desat',
    label: '柔彩減光',
    desc: '低飽和度',
  },
  {
    id: 'grayscale',
    label: '漸進黑白',
    desc: '深夜戒律',
  },
];

const DIMMER_PRESETS = [
  { value: 0, label: '關閉' },
  { value: 50, label: '1/5' },
  { value: 65, label: '1/10' },
  { value: 80, label: '極暗' },
];

function EyeCareSheetContent({
  guardianSettings,
  onUpdateGuardian,
  circadianState,
  colorSnoozed,
  colorSnoozeRemainingMinutes,
  onToggleColorSnooze,
  onClearColorSnooze,
  oledDimmer,
  onToggleOledDimmer,
  onSetOledDimmerPercent,
  onToggleOledPureBlack,
  onClose,
}) {
  const dialogRef = useRef(null);
  useDialogFocus(dialogRef, true);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const warmthIntensity = guardianSettings.warmthIntensity ?? 65;
  const kelvin = estimateColorTempKelvin(warmthIntensity / 100);
  const currentMode = guardianSettings.nightColorMode || 'grayscale';
  const showDayHint =
    !colorSnoozed &&
    circadianState?.phase === 'day' &&
    !guardianSettings.alwaysWarmEnabled;

  const handleSelectMode = (modeId) => {
    onClearColorSnooze?.();
    onUpdateGuardian('nightColorMode', modeId);
  };

  return (
    <div
      className="sheet-overlay eyecare-sheet-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="sheet eyecare-sheet"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="eyecare-sheet-title"
        tabIndex={-1}
      >
        <div className="sheet-grabber" />

        <div className="sheet-head">
          <div className="sheet-heading">
            <h2 className="sheet-title" id="eyecare-sheet-title">護眼與光線</h2>
            <p className="sheet-summary eyecare-sheet-status" aria-live="polite">
              {circadianState?.label || '日間自然色彩'} · {formatWarmthKelvinLabel(warmthIntensity)}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn sheet-close"
            onClick={onClose}
            aria-label="關閉"
            title="關閉 (Esc)"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="eyecare-mode-group" role="group" aria-label="夜間護眼色彩模式">
          {NIGHT_MODES.map(({ id, label, desc }) => {
            const active = currentMode === id;
            return (
              <button
                key={id}
                type="button"
                className={`eyecare-mode-btn${active ? ' active' : ''}`}
                aria-pressed={active}
                onClick={() => handleSelectMode(id)}
              >
                <span className="eyecare-mode-label">{label}</span>
                <span className="eyecare-mode-desc">{desc}</span>
              </button>
            );
          })}
        </div>

        {showDayHint && (
          <p className="eyecare-day-hint">
            目前為白天時段，已儲存夜間偏好；開啟下方「全時立即濾藍光」即可立刻護眼。
          </p>
        )}

        <div className="eyecare-slider-block">
          <div className="eyecare-slider-head">
            <label htmlFor="eyecare-warmth-slider" className="eyecare-slider-label">
              濾藍光色溫強度
            </label>
            <span className="eyecare-slider-value">{kelvin}K</span>
          </div>
          <input
            id="eyecare-warmth-slider"
            type="range"
            aria-label="濾藍光色溫強度"
            aria-valuetext={`${warmthIntensity}%，約 ${kelvin}K`}
            className="duration-slider eyecare-warmth-slider"
            min={10}
            max={100}
            step={1}
            value={warmthIntensity}
            style={{ '--pct': `${((warmthIntensity - 10) / 90) * 100}%` }}
            onChange={(e) => onUpdateGuardian('warmthIntensity', Number(e.target.value))}
          />
        </div>

        <div className="eyecare-quick-actions">
          <button
            type="button"
            className={`eyecare-pill-btn${guardianSettings.alwaysWarmEnabled ? ' active' : ''}`}
            aria-pressed={Boolean(guardianSettings.alwaysWarmEnabled)}
            onClick={() => onUpdateGuardian('alwaysWarmEnabled', !guardianSettings.alwaysWarmEnabled)}
          >
            全時立即濾藍光
          </button>

          <button
            type="button"
            className={`eyecare-pill-btn${colorSnoozed ? ' active' : ''}`}
            aria-pressed={Boolean(colorSnoozed)}
            onClick={() => onToggleColorSnooze(30)}
          >
            {colorSnoozed ? `恢復護眼 (${colorSnoozeRemainingMinutes}m)` : '暫停變色 30m'}
          </button>
        </div>

        <div className="eyecare-dimmer-block">
          <div className="eyecare-slider-head">
            <span className="eyecare-dimmer-title">
              <MoonDimIcon size={13} />
              OLED 螢幕調暗
            </span>
            <span className="eyecare-dimmer-caption">
              {oledDimmer.enabled
                ? (oledDimmer.pureBlack
                    ? '純黑無光'
                    : `${oledDimmer.percent}% · ${formatOledLuminanceLabel(oledDimmer.percent)}`)
                : '已關閉'}
            </span>
          </div>

          <div className="eyecare-dimmer-presets" role="group" aria-label="快速螢幕調暗預設">
            {DIMMER_PRESETS.map(({ value, label }) => {
              const active =
                value === 0
                  ? !oledDimmer.enabled
                  : oledDimmer.enabled && !oledDimmer.pureBlack && oledDimmer.percent === value;
              return (
                <button
                  key={value}
                  type="button"
                  className={`eyecare-dimmer-btn${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    if (value === 0) {
                      onToggleOledDimmer(false);
                    } else {
                      onSetOledDimmerPercent(value, true);
                    }
                  }}
                >
                  {label}
                </button>
              );
            })}
            <button
              type="button"
              className={`eyecare-dimmer-btn${oledDimmer.enabled && oledDimmer.pureBlack ? ' active' : ''}`}
              aria-pressed={Boolean(oledDimmer.enabled && oledDimmer.pureBlack)}
              onClick={onToggleOledPureBlack}
            >
              純黑
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function EyeCareSheet({ visible, ...props }) {
  if (!visible) return null;
  return <EyeCareSheetContent {...props} />;
}
