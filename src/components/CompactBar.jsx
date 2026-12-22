import React, { useEffect, useRef, useState } from 'react';
import { PlayIcon, PauseIcon, ExpandIcon, DodgeIcon } from './Icons';
import './CompactBar.css';

const RADIUS = 16;
const CIRC = 2 * Math.PI * RADIUS;

const MODE_LABEL = { focus: '專注', shortBreak: '短休息', longBreak: '長休息' };

/**
 * Island: the whole widget as one capsule — progress ring, time, dodge, and quick play/pause.
 * Supports Alt-hover mouse pass-through (ghost mode) and one-click/double-click edge dodging.
 */
const CompactBar = ({
  minutes,
  seconds,
  mode,
  isActive,
  progress,
  isTransitioning,
  circadianState,
  meetingActive,
  onToggle,
  onExpand,
  onDodge,
}) => {
  const time = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  const offset = CIRC * (1 - Math.min(1, Math.max(0, progress)));
  const [ghost, setGhost] = useState(false);
  const hoveredRef = useRef(false);

  let modeSuffix = '';
  if (meetingActive) {
    modeSuffix = ' · 勿擾';
  } else if (circadianState?.phase && circadianState.phase !== 'day' && circadianState.phase !== 'color-snoozed') {
    if (circadianState.phase.includes('grayscale') || circadianState.phase === 'break-enforcement') {
      modeSuffix = ' · 黑白';
    } else if (circadianState.phase.includes('soft')) {
      modeSuffix = ' · 柔彩';
    } else if (circadianState.phase.includes('warm') || circadianState.phase === 'evening-warm') {
      modeSuffix = ' · 暖光';
    }
  }
  const modeText = `${MODE_LABEL[mode] || ''}${modeSuffix}`;

  useEffect(() => {
    const offGhost = window.electronAPI?.onIslandGhostChanged?.((next) => {
      setGhost(Boolean(next));
    });
    const onKeyDown = (e) => {
      if (e.altKey && hoveredRef.current && !ghost) {
        setGhost(true);
        window.electronAPI?.setIslandGhost?.(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      offGhost?.();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [ghost]);

  const handleMouseMove = (e) => {
    hoveredRef.current = true;
    if (e.altKey && !ghost) {
      setGhost(true);
      window.electronAPI?.setIslandGhost?.(true);
    }
  };

  const handleDodge = () => {
    if (onDodge) {
      onDodge();
    } else {
      window.electronAPI?.dodgeIsland?.();
    }
  };

  return (
    <div
      className="compact-bar"
      role="group"
      aria-label="島嶼計時器"
      data-mode={mode}
      data-active={String(isActive)}
      data-ghost={ghost ? 'true' : 'false'}
      onMouseEnter={() => { hoveredRef.current = true; }}
      onMouseLeave={() => { hoveredRef.current = false; }}
      onMouseMove={handleMouseMove}
    >
      <svg className="compact-ring" width="34" height="34" viewBox="0 0 40 40" aria-hidden="true">
        <circle className="compact-ring-bg" cx="20" cy="20" r={RADIUS} />
        <circle
          className="compact-ring-fg"
          cx="20"
          cy="20"
          r={RADIUS}
          style={{ strokeDashoffset: offset }}
        />
      </svg>

      <div
        className="compact-readout"
        onDoubleClick={handleDodge}
        title={`${MODE_LABEL[mode] || ''} ${time} · 雙擊或按 D 閃避 · 按住 Alt 穿透點擊`}
      >
        <span className="compact-time">{time}</span>
        <span className="compact-mode">{modeText}</span>
      </div>

      <button
        type="button"
        className={`compact-play ${isActive ? 'is-active' : 'is-paused'}`}
        onClick={onToggle}
        disabled={isTransitioning}
        aria-label={isActive ? '暫停計時' : '開始計時'}
        title={isActive ? '暫停計時 (Space)' : '開始計時 (Space)'}
      >
        {isActive ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
      </button>

      <button
        type="button"
        className="icon-btn compact-dodge"
        onClick={handleDodge}
        aria-label="閃避位置"
        title="閃避到角落 (快捷鍵 D)"
      >
        <DodgeIcon size={14} />
      </button>

      <button
        type="button"
        className="icon-btn compact-expand"
        onClick={onExpand}
        aria-label="展開"
        title="展開 (快捷鍵 I)"
      >
        <ExpandIcon size={15} />
      </button>
    </div>
  );
};

export default CompactBar;
