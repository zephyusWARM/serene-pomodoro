import React, { useEffect, useRef, useState } from 'react';
import useDialogFocus from '../hooks/useDialogFocus';
import { readIntentionHistory, readStats } from '../utils/persistence';
import { summarizeWeek } from '../utils/weekSummary';
import { CloseIcon } from './Icons';
import './TodaySheet.css';

const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
const WEEKDAY_LONG = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const REFLECTION_TEXT = {
  fulfilled: '圓滿實踐',
  progressed: '穩步推進',
  deferred: '留待明日',
};
// Bars scale to the busiest day, but never so tightly that one session looks like a full day.
const MIN_SCALE = 4;

const describe = ({ weekTotal, streak }) => {
  if (weekTotal === 0) return '這週還沒有專注紀錄，開始第一段吧。';
  const streakText = streak > 1 ? `，已連續 ${streak} 天` : '';
  return `這週完成 ${weekTotal} 段專注${streakText}。`;
};

function TodaySheetContent({ todayCount, focusDuration = 25, onClose, onOpenShutdown }) {
  const dialogRef = useRef(null);
  useDialogFocus(dialogRef, true);

  // Read on every render: the sheet is small, the stored stats already include each finished session,
  // and todayCount re-renders it right after one is saved, so the bars and streak never go stale.
  const summary = summarizeWeek(readStats(localStorage));
  const history = readIntentionHistory(localStorage);
  const todayKey = summary.days[summary.days.length - 1]?.key;
  const [selectedDayKey, setSelectedDayKey] = useState(todayKey);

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

  const scale = Math.max(MIN_SCALE, summary.max);
  const activeDay = summary.days.find((d) => d.key === selectedDayKey) || summary.days[summary.days.length - 1];
  const dayRecord = activeDay ? history[activeDay.key] : null;

  return (
    <div
      className="sheet-overlay"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        className="sheet"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        tabIndex={-1}
      >
        {/* Grabber: also the part of the sheet that still drags the window. */}
        <div className="sheet-grabber" />

        <div className="sheet-head">
          <div className="sheet-heading">
            <h2 className="sheet-title" id="sheet-title">本週</h2>
            <p className="sheet-summary">{describe(summary)}</p>
          </div>
          <button type="button" className="icon-btn sheet-close" onClick={onClose} aria-label="關閉" title="關閉 (Esc)">
            <CloseIcon size={14} />
          </button>
        </div>

        <ul className="week" aria-label="最近七天的專注段數">
          {summary.days.map((day) => {
            const isSelected = activeDay?.key === day.key;
            return (
              <li
                key={day.key}
                className={`week-day${day.isToday ? ' today' : ''}${isSelected ? ' selected' : ''}`}
                aria-label={`${WEEKDAY_LONG[day.weekday]}${day.isToday ? '（今天）' : ''} ${day.count} 段`}
              >
                <button
                  type="button"
                  className="week-day-btn"
                  onClick={() => setSelectedDayKey(day.key)}
                  aria-pressed={isSelected}
                  aria-label={`檢視 ${WEEKDAY_LONG[day.weekday]}${day.isToday ? '（今天）' : ''} ${day.count} 段紀錄`}
                >
                  <span className="week-count" aria-hidden="true">{day.count > 0 ? day.count : ''}</span>
                  <span className="week-track" aria-hidden="true">
                    <span
                      className="week-bar"
                      style={{ height: day.count > 0 ? `${Math.max(8, (day.count / scale) * 100)}%` : '3px' }}
                    />
                  </span>
                  <span className="week-label" aria-hidden="true">{WEEKDAY_SHORT[day.weekday]}</span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="sheet-today-row">
          <p className="sheet-today">
            今日 <span className="sheet-today-count">{todayCount}</span> 段
            {todayCount > 0 && (
              <span className="sheet-today-estimate">
                {(() => {
                  const mins = Math.round(todayCount * (focusDuration || 25));
                  if (mins >= 60) {
                    const h = Math.floor(mins / 60);
                    const m = mins % 60;
                    return m > 0 ? ` · 約 ${h}h ${m}m` : ` · 約 ${h}h`;
                  }
                  return ` · 約 ${mins}m`;
                })()}
              </span>
            )}
          </p>
          {onOpenShutdown && (
            <button
              type="button"
              className="shutdown-ritual-btn"
              onClick={() => {
                onClose();
                onOpenShutdown();
              }}
            >
              今日收工結算
            </button>
          )}
        </div>

        <div className="sheet-ritual" aria-live="polite">
          <span className="sheet-ritual-date">
            {activeDay?.isToday ? '今日心向與收工' : `${WEEKDAY_LONG[activeDay?.weekday ?? 0]}回顧`}
          </span>
          {dayRecord ? (
            <p className="sheet-ritual-text">
              {dayRecord.intention ? `「${dayRecord.intention}」` : '尚未設定心向'}
              {dayRecord.reflection ? ` · ${REFLECTION_TEXT[dayRecord.reflection] || ''}` : ''}
              {dayRecord.note ? ` — ${dayRecord.note}` : ''}
            </p>
          ) : (
            <p className="sheet-ritual-text muted">尚無心向或收工筆記</p>
          )}
        </div>
      </div>
    </div>
  );
}

export default function TodaySheet({ visible, todayCount, focusDuration = 25, onClose, onOpenShutdown }) {
  if (!visible) return null;
  return (
    <TodaySheetContent
      todayCount={todayCount}
      focusDuration={focusDuration}
      onClose={onClose}
      onOpenShutdown={onOpenShutdown}
    />
  );
}
