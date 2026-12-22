import { useEffect, useRef } from 'react';

/**
 * AmbientPlayer — Web Audio API synthesis
 * Rain  : Paul Kellet 1/f pink noise + gentle highpass/lowpass (warm organic rainfall)
 * Forest: brownian noise + bandpass with slow 0.12 Hz LFO wind breathing
 * Café  : mid-range bandpass noise
 *
 * Each sound effect invocation owns and cleans up its own node graph to avoid cross-fade races,
 * leaks, or pops across rapid switches and unmount.
 */

const FADE_SEC = 0.45;
const CLEANUP_MS = 520;
const BASE_VOL = { rain: 0.24, forest: 0.20, cafe: 0.16 };

function createNoiseNodes(ctx, type) {
  const bufferSize = ctx.sampleRate * 3;
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  if (type === 'rain') {
    // Paul Kellet's refined 7-state pink noise filter for natural, non-fatiguing rain
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
  } else if (type === 'forest') {
    let last = 0;
    for (let i = 0; i < bufferSize; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      data[i] = last * 3.5;
    }
  } else { // cafe
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
  }

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, ctx.currentTime);

  const filters = [];
  let lfo = null;
  let lfoGain = null;

  if (type === 'rain') {
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 110; hp.Q.value = 0.5;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1850; lp.Q.value = 0.4;
    filters.push(hp, lp);
    src.connect(hp); hp.connect(lp); lp.connect(gain);
  } else if (type === 'forest') {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 680; bp.Q.value = 0.85;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 2400;
    filters.push(bp, lp);
    lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.12;
    lfoGain = ctx.createGain();
    lfoGain.gain.value = 140;
    lfo.connect(lfoGain);
    lfoGain.connect(bp.frequency);
    lfo.start();
    src.connect(bp); bp.connect(lp); lp.connect(gain);
  } else { // cafe — warmer band
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 1000; bp.Q.value = 1.0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 3200;
    filters.push(bp, lp);
    src.connect(bp); bp.connect(lp); lp.connect(gain);
  }

  return { src, gain, lfo, lfoGain, filters };
}

function teardownGraph(graph) {
  if (!graph) return;
  const { src, gain, lfo, lfoGain, filters = [] } = graph;
  try { src?.stop(); } catch { /* ignore already stopped */ }
  try { lfo?.stop(); } catch { /* ignore already stopped */ }
  try { src?.disconnect(); } catch { /* ignore */ }
  try { lfo?.disconnect(); } catch { /* ignore */ }
  try { lfoGain?.disconnect(); } catch { /* ignore */ }
  for (const node of filters) {
    try { node?.disconnect(); } catch { /* ignore */ }
  }
  try { gain?.disconnect(); } catch { /* ignore */ }
}

function computeTargetGain(type, vol, isSoft) {
  const safeVol = Math.min(1, Math.max(0.1, Number.isFinite(vol) ? vol : 0.7));
  const base = BASE_VOL[type] ?? 0.18;
  return base * safeVol * (isSoft ? 0.55 : 1);
}

const AmbientPlayer = ({ sound, volume = 0.7, soften = false }) => {
  const ctxRef = useRef(null);
  const activeAudioRef = useRef(null);
  const volRef = useRef({ volume, soften });

  useEffect(() => {
    volRef.current = { volume, soften };
  }, [volume, soften]);

  useEffect(() => {
    if (!sound || sound === 'none') {
      activeAudioRef.current = null;
      return undefined;
    }

    let ctx = ctxRef.current;
    try {
      if (!ctx || ctx.state === 'closed') {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return undefined;
        ctx = new AudioCtx();
        ctxRef.current = ctx;
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    } catch {
      return undefined;
    }

    let graph = null;
    try {
      graph = createNoiseNodes(ctx, sound);
      graph.gain.connect(ctx.destination);
      graph.src.start(0, Math.random() * 2);
      const now = ctx.currentTime;
      const target = computeTargetGain(sound, volRef.current.volume, volRef.current.soften);
      graph.gain.gain.setValueAtTime(0, now);
      graph.gain.gain.linearRampToValueAtTime(target, now + FADE_SEC);
    } catch {
      teardownGraph(graph);
      return undefined;
    }

    const session = { ctx, gain: graph.gain, sound };
    activeAudioRef.current = session;

    return () => {
      if (activeAudioRef.current === session) {
        activeAudioRef.current = null;
      }
      try {
        if (ctx.state !== 'closed') {
          const t = ctx.currentTime;
          graph.gain.gain.cancelScheduledValues(t);
          graph.gain.gain.setValueAtTime(graph.gain.gain.value, t);
          graph.gain.gain.linearRampToValueAtTime(0, t + FADE_SEC);
        }
      } catch {
        // ignore audio scheduling errors during teardown
      }
      const dyingGraph = graph;
      setTimeout(() => {
        teardownGraph(dyingGraph);
      }, CLEANUP_MS);
    };
  }, [sound]);

  // Smooth live volume / break-softening adjustment without recreating audio buffers
  useEffect(() => {
    const active = activeAudioRef.current;
    if (!active || !active.ctx || active.ctx.state === 'closed') return;
    try {
      const now = active.ctx.currentTime;
      const target = computeTargetGain(active.sound, volume, soften);
      active.gain.gain.cancelScheduledValues(now);
      active.gain.gain.setValueAtTime(active.gain.gain.value, now);
      active.gain.gain.linearRampToValueAtTime(target, now + 0.4);
    } catch {
      // ignore if audio context closed mid-transition
    }
  }, [volume, soften]);

  // Close AudioContext on unmount after fade-out completes
  useEffect(() => () => {
    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (ctx && ctx.state !== 'closed') {
      setTimeout(() => {
        ctx.close().catch(() => {});
      }, CLEANUP_MS + 60);
    }
  }, []);

  return null;
};

export default AmbientPlayer;
