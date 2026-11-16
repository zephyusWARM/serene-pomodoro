import React, { useEffect, useRef, useState } from 'react';
import useDialogFocus from '../hooks/useDialogFocus';
import { getLocalToday } from '../hooks/useMorningIntention';
import { readIntentionHistory, writeIntentionEntry } from '../utils/persistence';
import { CloseIcon, LongBreakIcon, SparkleIcon } from './Icons';
import './EveningShutdownModal.css';

const REFLECTIONS = [
  { id: 'fulfilled', label: '圓滿實踐', desc: '今天有照著心意前行' },
  { id: 'progressed', label: '穩步推進', desc: '有在前進就已經很好' },
  { id: 'deferred', label: '留待明日', desc: '適時放手也是智慧' },
];

function EveningShutdownContent({ todayIntention, todayCount, onClose, onSaved }) {
  const today = getLocalToday();
  const initial = readIntentionHistory(localStorage)[today] || {};
  const [reflection, setReflection] = useState(initial.reflection || 'fulfilled');
  const [note, setNote] = useState(initial.note || '');
  const [saved, setSaved] = useState(false);
  const dialogRef = useRef(null);
  const confirmTimerRef = useRef(null);

  useDialogFocus(dialogRef, true);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleConfirm = () => {
    if (saved) return;
    writeIntentionEntry(localStorage, today, {
      intention: todayIntention || initial.intention || '',
      reflection,
      note: note.trim(),
    });
    setSaved(true);
    if (onSaved) onSaved();
    confirmTimerRef.current = setTimeout(() => {
      confirmTimerRef.current = null;
      onClose();
    }, 900);
  };

  return (
    <div
      className="shutdown-modal-card"
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="shutdown-title"
      tabIndex={-1}
    >
      <div className="shutdown-grabber" />

      {saved ? (
        <div className="shutdown-done-view">
          <LongBreakIcon size={30} className="shutdown-done-icon" />
          <h2 className="shutdown-done-title" id="shutdown-title">今日已好好收尾</h2>
          <p className="shutdown-done-sub">
            完成 {todayCount} 段專注 · 安心把時間交還給自己
          </p>
        </div>
      ) : (
        <>
          <div className="shutdown-badge">
            <SparkleIcon size={12} className="shutdown-badge-icon" />
            <span>晚間收工儀式</span>
          </div>

          <h2 className="shutdown-title" id="shutdown-title">今天過得如何？</h2>

          <p className="shutdown-summary">
            今日完成 <strong>{todayCount}</strong> 段專注
            {todayIntention ? ` · 心向「${todayIntention}」` : ''}
          </p>

          <div className="shutdown-options" role="group" aria-label="今日回顧狀態">
            {REFLECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`shutdown-option ${reflection === item.id ? 'selected' : ''}`}
                aria-pressed={reflection === item.id}
                onClick={() => setReflection(item.id)}
              >
                <span className="shutdown-option-label">{item.label}</span>
                <span className="shutdown-option-desc">{item.desc}</span>
              </button>
            ))}
          </div>

          <input
            type="text"
            className="shutdown-note-input"
            aria-label="今日收工隨筆"
            placeholder="留下一句給明天的收尾備忘（選填）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={50}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleConfirm();
              }
            }}
          />

          <div className="shutdown-actions">
            <button type="button" className="shutdown-confirm-btn" onClick={handleConfirm}>
              完成今日收工
            </button>
            <button type="button" className="shutdown-skip-btn" onClick={onClose}>
              稍後再填
            </button>
          </div>
        </>
      )}

      <button
        type="button"
        className="shutdown-close-corner"
        onClick={onClose}
        aria-label="關閉"
        title="關閉 (Esc)"
      >
        <CloseIcon size={14} />
      </button>
    </div>
  );
}

export default function EveningShutdownModal({
  visible,
  todayIntention,
  todayCount,
  onClose,
  onSaved,
}) {
  if (!visible) return null;

  return (
    <div
      className="shutdown-modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <EveningShutdownContent
        todayIntention={todayIntention}
        todayCount={todayCount}
        onClose={onClose}
        onSaved={onSaved}
      />
    </div>
  );
}
