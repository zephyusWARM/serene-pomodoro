const { app, BrowserWindow, ipcMain, screen, Tray, Menu, powerMonitor, globalShortcut } = require('electron');
const { spawn, execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const path = require('path');

// 判斷是否為開發模式
const isDev = process.env.NODE_ENV === 'development';
const isTestProfile = Boolean(process.env.SERENE_TEST_PROFILE);

const MAIN_APP_URL = isDev
    ? 'http://localhost:5173'
    : pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
const OVERLAY_URL = pathToFileURL(path.join(__dirname, 'overlay.html')).href;
const EYE_REMINDER_URL = pathToFileURL(path.join(__dirname, 'eye-reminder.html')).href;
const BREAK_GLOW_URL = pathToFileURL(path.join(__dirname, 'break-glow.html')).href;
const DIMMER_URL = pathToFileURL(path.join(__dirname, 'dimmer.html')).href;

function normalizeBaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return '';
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '').toLowerCase();
        }
        if (parsed.protocol === 'file:') {
            return `${parsed.origin}${parsed.pathname}`.toLowerCase();
        }
    } catch (_) {
        // ignore invalid URLs
    }
    return '';
}

const NORMALIZED_MAIN_URL = normalizeBaseUrl(MAIN_APP_URL);
const NORMALIZED_OVERLAY_URL = normalizeBaseUrl(OVERLAY_URL);
const NORMALIZED_EYE_URL = normalizeBaseUrl(EYE_REMINDER_URL);
const NORMALIZED_GLOW_URL = normalizeBaseUrl(BREAK_GLOW_URL);
const NORMALIZED_DIMMER_URL = normalizeBaseUrl(DIMMER_URL);

function matchesAllowedUrl(candidate, allowedNormalized) {
    const norm = normalizeBaseUrl(candidate);
    if (!norm || !allowedNormalized) return false;
    if (isDev && allowedNormalized === NORMALIZED_MAIN_URL) {
        return norm === NORMALIZED_MAIN_URL || norm.startsWith(`${NORMALIZED_MAIN_URL}/`);
    }
    return norm === allowedNormalized;
}

function hardenWebContents(win, allowedNormalized) {
    if (!win || win.isDestroyed()) return;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, targetUrl) => {
        if (!matchesAllowedUrl(targetUrl, allowedNormalized)) {
            event.preventDefault();
        }
    });
}

function isTrustedMainSender(event) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (event.sender !== mainWindow.webContents) return false;
    const frameUrl = event.senderFrame?.url || event.sender.getURL();
    return matchesAllowedUrl(frameUrl, NORMALIZED_MAIN_URL);
}

function isTrustedWindowSender(event, targetWindow, allowedNormalized) {
    if (!targetWindow || targetWindow.isDestroyed()) return false;
    if (event.sender !== targetWindow.webContents) return false;
    const frameUrl = event.senderFrame?.url || event.sender.getURL();
    return matchesAllowedUrl(frameUrl, allowedNormalized);
}

let mainWindow;
let overlayWindow = null;
let eyeReminderWindow = null;
let eyeReminderAutoCloseTimer = null;
let breakGlowWindows = [];
let dimmerWindows = [];
let pureBlackTimer = null;
const oledDimmerState = {
    enabled: false,
    percent: 65,
    pureBlack: false,
};
let lastDimmerData = { opacity: 0.65, noticeText: '' };
let tray = null;

// ── Guardian system state (color matrix, meeting shield, idle radar, island dodge/ghost) ──
const ISLAND_ANCHORS = ['top-right', 'top-left', 'top-center', 'bottom-right'];
const IDENTITY_MATRIX = [
    1, 0, 0, 0, 0,
    0, 1, 0, 0, 0,
    0, 0, 1, 0, 0,
    0, 0, 0, 1, 0,
    0, 0, 0, 0, 1,
];

const guardianSystemState = {
    saturation: 1,
    warmth: 0,
    brightness: 1,
    phase: 'day',
    matrix: [...IDENTITY_MATRIX],
    micOrCamActive: false,
    meetingManualMode: false,
    islandAnchorIndex: -1,
    islandAnchor: 'center',
    islandGhost: false,
    qaIdleOverride: null,
    qaMicOverride: null,
};

let magWorker = null;
let magWorkerReady = false;
let magPendingLine = null;
let magCleanupComplete = false;
let lastSentMatrixKey = '';
let liveAppliedMatrix = [...IDENTITY_MATRIX];
let matrixAnimTimer = null;
let meetingPollTimer = null;
let meetingCheckInFlight = false;
let meetingProbeSeq = 0;
let meetingChildProc = null;
let lastBreakGlowData = { timeText: '05:00', percent: 0, mode: 'shortBreak', warning: false };
let islandGhostInterval = null;
let islandGhostSafetyTimer = null;

function isIdentityMatrix(matrix) {
    if (!Array.isArray(matrix) || matrix.length !== 25) return true;
    return IDENTITY_MATRIX.every((v, i) => Math.abs(matrix[i] - v) < 0.001);
}

function startMagWorker() {
    if (process.platform !== 'win32' || isTestProfile) return null;
    if (magWorker && !magWorker.killed) return magWorker;

    const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$code = @'
using System;
using System.Runtime.InteropServices;
public class SereneMag {
    [StructLayout(LayoutKind.Sequential)]
    public struct MAGCOLOREFFECT {
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 25)]
        public float[] transform;
    }
    [DllImport("Magnification.dll", SetLastError = true)]
    public static extern bool MagInitialize();
    [DllImport("Magnification.dll", SetLastError = true)]
    public static extern bool MagUninitialize();
    [DllImport("Magnification.dll", SetLastError = true)]
    public static extern bool MagSetFullscreenColorEffect(ref MAGCOLOREFFECT pEffect);
}
'@
Add-Type -TypeDefinition $code
$initialized = $false
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $cmd = $line.Trim()
    if ($cmd -eq 'EXIT') { break }
    if ($cmd -eq 'RESET') {
        if ($initialized) {
            $eff = New-Object SereneMag+MAGCOLOREFFECT
            $eff.transform = [float[]]@(1,0,0,0,0, 0,1,0,0,0, 0,0,1,0,0, 0,0,0,1,0, 0,0,0,0,1)
            [SereneMag]::MagSetFullscreenColorEffect([ref]$eff) | Out-Null
            [SereneMag]::MagUninitialize() | Out-Null
            $initialized = $false
        }
        continue
    }
    $parts = $cmd -split '\\s+'
    if ($parts.Length -eq 25) {
        if (-not $initialized) {
            $initialized = [SereneMag]::MagInitialize()
        }
        if ($initialized) {
            $vals = New-Object float[] 25
            for ($i = 0; $i -lt 25; $i++) {
                $vals[$i] = [float]::Parse($parts[$i], [System.Globalization.CultureInfo]::InvariantCulture)
            }
            $eff = New-Object SereneMag+MAGCOLOREFFECT
            $eff.transform = $vals
            [SereneMag]::MagSetFullscreenColorEffect([ref]$eff) | Out-Null
        }
    }
}
if ($initialized) {
    $eff = New-Object SereneMag+MAGCOLOREFFECT
    $eff.transform = [float[]]@(1,0,0,0,0, 0,1,0,0,0, 0,0,1,0,0, 0,0,0,1,0, 0,0,0,0,1)
    [SereneMag]::MagSetFullscreenColorEffect([ref]$eff) | Out-Null
    [SereneMag]::MagUninitialize() | Out-Null
}
`.trim();

    try {
        magWorker = spawn(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
            { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }
        );
        magWorkerReady = true;
        magWorker.on('exit', () => {
            clearMatrixAnimTimer();
            liveAppliedMatrix = [...IDENTITY_MATRIX];
            magWorker = null;
            magWorkerReady = false;
            lastSentMatrixKey = '';
        });
        magWorker.on('error', () => {
            clearMatrixAnimTimer();
            liveAppliedMatrix = [...IDENTITY_MATRIX];
            magWorker = null;
            magWorkerReady = false;
            lastSentMatrixKey = '';
        });
        if (magPendingLine && magWorker.stdin.writable) {
            magWorker.stdin.write(magPendingLine);
            magPendingLine = null;
        }
    } catch (_) {
        magWorker = null;
        magWorkerReady = false;
        lastSentMatrixKey = '';
    }
    return magWorker;
}

function sanitizeMatrix(matrix) {
    if (!Array.isArray(matrix) || matrix.length !== 25) return [...IDENTITY_MATRIX];
    return matrix.map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(4, Math.max(-4, n)) : 0));
}

function clearMatrixAnimTimer() {
    if (matrixAnimTimer) {
        clearInterval(matrixAnimTimer);
        matrixAnimTimer = null;
    }
}

function writeMagLine(line) {
    if (app.isQuiting) return;
    const worker = startMagWorker();
    if (worker && magWorkerReady && worker.stdin && worker.stdin.writable) {
        try {
            worker.stdin.write(line);
        } catch (_) {
            lastSentMatrixKey = '';
        }
    } else {
        magPendingLine = line;
    }
}

function applyWindowsColorMatrix(matrix) {
    const targetMatrix = sanitizeMatrix(matrix);
    const identity = isIdentityMatrix(targetMatrix);
    guardianSystemState.matrix = targetMatrix;

    if (process.platform !== 'win32' || isTestProfile || app.isQuiting) return;

    const finalLine = identity ? 'RESET\n' : `${targetMatrix.map((n) => Number(n).toFixed(4)).join(' ')}\n`;
    if (finalLine === lastSentMatrixKey) return;
    lastSentMatrixKey = finalLine;

    clearMatrixAnimTimer();

    if (identity && !magWorker) {
        liveAppliedMatrix = [...IDENTITY_MATRIX];
        return;
    }

    const startMatrix = [...liveAppliedMatrix];
    let maxDelta = 0;
    for (let i = 0; i < 25; i++) {
        const d = Math.abs(targetMatrix[i] - startMatrix[i]);
        if (d > maxDelta) maxDelta = d;
    }

    if (maxDelta <= 0.08) {
        liveAppliedMatrix = [...targetMatrix];
        writeMagLine(finalLine);
        return;
    }

    // Smooth cubic ease-out transition (~270ms across 6 frames)
    const steps = 6;
    let step = 0;
    matrixAnimTimer = setInterval(() => {
        step += 1;
        if (step >= steps) {
            clearMatrixAnimTimer();
            liveAppliedMatrix = [...targetMatrix];
            writeMagLine(finalLine);
            return;
        }
        const t = step / steps;
        const eased = 1 - Math.pow(1 - t, 3);
        const frame = startMatrix.map((v, idx) => v + (targetMatrix[idx] - v) * eased);
        liveAppliedMatrix = frame;
        writeMagLine(`${frame.map((n) => Number(n).toFixed(4)).join(' ')}\n`);
    }, 45);
}

function shutdownMagWorker() {
    clearMatrixAnimTimer();
    liveAppliedMatrix = [...IDENTITY_MATRIX];
    if (!magWorker) return Promise.resolve();
    const w = magWorker;
    lastSentMatrixKey = '';
    magPendingLine = null;
    return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            magWorker = null;
            magWorkerReady = false;
            resolve();
        };
        w.once('exit', finish);
        try {
            if (w.stdin && w.stdin.writable) {
                w.stdin.write('RESET\nEXIT\n');
                w.stdin.end();
            }
        } catch (_) {
            // ignore pipe errors
        }
        setTimeout(() => {
            try {
                if (!w.killed) w.kill();
            } catch (_) {
                // ignore
            }
            finish();
        }, 900);
    });
}

function parseRegConsentActiveOutput(stdout) {
    if (typeof stdout !== 'string' || !stdout) return false;
    const blocks = stdout.split(/(?:\r?\n){2,}/);
    const startRe = /LastUsedTimeStart\s+REG_QWORD\s+0x(?!0+\b)[0-9a-fA-F]+/i;
    const stopZeroRe = /LastUsedTimeStop\s+REG_QWORD\s+0x0+\b/i;
    return blocks.some((block) => startRe.test(block) && stopZeroRe.test(block));
}

function checkWindowsMeetingActivity() {
    if (app.isQuiting) return;
    if (guardianSystemState.qaMicOverride !== null) {
        guardianSystemState.micOrCamActive = Boolean(guardianSystemState.qaMicOverride);
        return;
    }
    if (process.platform !== 'win32' || isTestProfile) return;
    if (meetingCheckInFlight) return;

    const seq = ++meetingProbeSeq;
    meetingCheckInFlight = true;

    const micKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';
    const camKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam';

    meetingChildProc = execFile(
        'reg.exe',
        ['query', micKey, '/s'],
        { windowsHide: true, timeout: 3000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
            if (seq !== meetingProbeSeq || app.isQuiting) return;
            if (!err && parseRegConsentActiveOutput(stdout)) {
                meetingCheckInFlight = false;
                meetingChildProc = null;
                guardianSystemState.micOrCamActive = true;
                return;
            }
            meetingChildProc = execFile(
                'reg.exe',
                ['query', camKey, '/s'],
                { windowsHide: true, timeout: 3000, maxBuffer: 8 * 1024 * 1024 },
                (camErr, camStdout) => {
                    if (seq !== meetingProbeSeq || app.isQuiting) return;
                    meetingCheckInFlight = false;
                    meetingChildProc = null;
                    guardianSystemState.micOrCamActive = !camErr && parseRegConsentActiveOutput(camStdout);
                }
            );
        }
    );
}

function getSystemIdleSeconds() {
    if (typeof guardianSystemState.qaIdleOverride === 'number' && Number.isFinite(guardianSystemState.qaIdleOverride)) {
        return Math.max(0, guardianSystemState.qaIdleOverride);
    }
    if (isTestProfile) {
        return 120;
    }
    try {
        return powerMonitor.getSystemIdleTime();
    } catch (_) {
        return 0;
    }
}

function clearIslandGhostTimers() {
    if (islandGhostInterval) {
        clearInterval(islandGhostInterval);
        islandGhostInterval = null;
    }
    if (islandGhostSafetyTimer) {
        clearTimeout(islandGhostSafetyTimer);
        islandGhostSafetyTimer = null;
    }
}

function setIslandGhostState(enabled) {
    clearIslandGhostTimers();
    const next = Boolean(enabled);
    guardianSystemState.islandGhost = next;

    if (!mainWindow || mainWindow.isDestroyed()) return false;

    if (next) {
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
        let sawCursorInside = false;
        islandGhostInterval = setInterval(() => {
            if (!mainWindow || mainWindow.isDestroyed()) {
                clearIslandGhostTimers();
                return;
            }
            const cursor = screen.getCursorScreenPoint();
            const b = mainWindow.getBounds();
            const inside =
                cursor.x >= b.x &&
                cursor.x <= b.x + b.width &&
                cursor.y >= b.y &&
                cursor.y <= b.y + b.height;
            if (inside) {
                sawCursorInside = true;
            } else if (sawCursorInside) {
                setIslandGhostState(false);
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('island-ghost-changed', false);
                }
            }
        }, 300);

        islandGhostSafetyTimer = setTimeout(() => {
            setIslandGhostState(false);
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('island-ghost-changed', false);
            }
        }, 5000);
    } else {
        mainWindow.setIgnoreMouseEvents(false);
    }
    return next;
}

function dodgeIslandWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const current = mainWindow.getBounds();
    const area = screen.getDisplayMatching(current).workArea;
    const margin = 16;

    guardianSystemState.islandAnchorIndex =
        (guardianSystemState.islandAnchorIndex + 1) % ISLAND_ANCHORS.length;
    const anchor = ISLAND_ANCHORS[guardianSystemState.islandAnchorIndex];
    guardianSystemState.islandAnchor = anchor;

    let x = current.x;
    let y = current.y;
    if (anchor === 'top-right') {
        x = area.x + area.width - current.width - margin;
        y = area.y + margin;
    } else if (anchor === 'top-left') {
        x = area.x + margin;
        y = area.y + margin;
    } else if (anchor === 'top-center') {
        x = Math.round(area.x + (area.width - current.width) / 2);
        y = area.y + margin;
    } else if (anchor === 'bottom-right') {
        x = area.x + area.width - current.width - margin;
        y = area.y + area.height - current.height - margin;
    }

    const clamped = {
        x: Math.min(Math.max(x, area.x), Math.max(area.x, area.x + area.width - current.width)),
        y: Math.min(Math.max(y, area.y), Math.max(area.y, area.y + area.height - current.height)),
        width: current.width,
        height: current.height,
    };

    const liftResizable = process.platform === 'linux' && !mainWindow.isResizable();
    if (liftResizable) mainWindow.setResizable(true);
    mainWindow.setBounds(clamped);
    if (liftResizable) mainWindow.setResizable(false);
    mainWindow.setAlwaysOnTop(true, 'floating');

    return { anchor, bounds: mainWindow.getBounds() };
}

// The widget has two shapes: the full 340x480 card and a 248x64 "island" capsule.
// Island mode is session state only: a fresh launch, or a reload of the renderer, is always the full card.
const WIDGET_SIZE = { width: 340, height: 480 };
const ISLAND_SIZE = { width: 248, height: 64 };
let widgetIsIsland = false;

// Resize the main window between the two shapes in place: the horizontal centre and the top edge stay
// where they are, and the result is kept fully inside the display it is on.
function setWidgetShape(island) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (island === widgetIsIsland) return widgetIsIsland;
    if (!island) setIslandGhostState(false);

    const current = mainWindow.getBounds();
    const target = island ? ISLAND_SIZE : WIDGET_SIZE;
    const area = screen.getDisplayMatching(current).workArea;
    const x = Math.round(current.x + (current.width - target.width) / 2);
    const bounds = {
        x: Math.min(Math.max(x, area.x), Math.max(area.x, area.x + area.width - target.width)),
        y: Math.min(Math.max(current.y, area.y), Math.max(area.y, area.y + area.height - target.height)),
        ...target,
    };

    // Some platforms (Linux window managers) ignore programmatic resizes of a non-resizable window.
    const liftResizable = process.platform === 'linux' && !mainWindow.isResizable();
    if (liftResizable) mainWindow.setResizable(true);
    mainWindow.setBounds(bounds);
    if (liftResizable) mainWindow.setResizable(false);

    widgetIsIsland = island;
    if (island) {
        guardianSystemState.islandAnchorIndex = -1;
        guardianSystemState.islandAnchor = 'center';
    }
    mainWindow.setAlwaysOnTop(true, 'floating');
    return widgetIsIsland;
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 340,
        height: 480,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        resizable: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            nodeIntegration: false,
            contextIsolation: true,
            backgroundThrottling: false,
        },
        autoHideMenuBar: true,
        title: 'Serene Guardian',
        // icon: path.join(__dirname, 'icon.png'),
    });

    if (isDev) {
        mainWindow.loadURL('http://localhost:5173');
    } else {
        mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }

    hardenWebContents(mainWindow, NORMALIZED_MAIN_URL);

    // Windows can drop the topmost style when a window is (re)shown, e.g. restored from the tray.
    // Re-assert it on every show so the floating widget stays above other windows.
    const keepOnTop = () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(true, 'floating');
    };
    mainWindow.once('ready-to-show', keepOnTop);
    mainWindow.on('show', keepOnTop);

    // backgroundThrottling is off so the countdown stays exact in the tray, which also keeps the
    // renderer drawing frames while hidden. Tell it the real on-screen state so it can pause purely
    // decorative animation (timekeeping is never gated on this).
    const sendVisibility = () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send('window-visibility', mainWindow.isVisible() && !mainWindow.isMinimized());
    };
    ['show', 'hide', 'minimize', 'restore'].forEach((event) => mainWindow.on(event, sendVisibility));
    mainWindow.webContents.on('did-finish-load', () => {
        sendVisibility();
        // A (re)loaded renderer starts as the full card, so the window must not stay an island.
        if (widgetIsIsland) setWidgetShape(false);
    });

    // 攔截關閉事件，改為隱藏到系統列
    mainWindow.on('close', (event) => {
        if (!app.isQuiting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// Windows: build the context menu when it is opened (right-click) instead of rebuilding a native
// menu every second while the countdown runs; it always shows the current time when opened.
// Other platforms keep the attached context menu (Linux requires it; macOS opens it on left-click).
const buildMenuOnDemand = process.platform === 'win32';
let lastTooltip = '';
let openTrayMenu = null; // keep the popped-up menu referenced while it is open

let currentTrayStatus = {
    timeText: '',
    mode: 'focus',
    isRunning: false,
    intentionText: '',
    nightColorMode: 'grayscale',
    alwaysWarmEnabled: false,
    colorSnoozed: false,
    circadianLabel: '',
};

function refreshTrayMenu() {
    if (!tray) return;

    let tooltip = 'Serene Guardian (靜謐守護者)';
    if (currentTrayStatus.timeText) {
        const modeName = currentTrayStatus.mode === 'focus' ? '專注' : (currentTrayStatus.mode === 'shortBreak' ? '短休息' : '長休息');
        tooltip = `${modeName} ${currentTrayStatus.timeText} · Serene Guardian`;
    }
    if (currentTrayStatus.intentionText) {
        tooltip += `\n今日心向：${currentTrayStatus.intentionText}`;
    }
    if (tooltip !== lastTooltip) {
        try {
            tray.setToolTip(tooltip);
            lastTooltip = tooltip;
        } catch (_) {
            // ignore
        }
    }

    if (!buildMenuOnDemand) tray.setContextMenu(buildTrayMenu());
}

function buildTrayMenu() {
    const modeLabels = {
        focus: '專注時段',
        shortBreak: '短休息',
        longBreak: '長休息',
    };
    const currentModeLabel = modeLabels[currentTrayStatus.mode] || '專注時段';

    const menuItems = [];

    // Current status header
    if (currentTrayStatus.timeText) {
        menuItems.push({
            label: `${currentModeLabel}：${currentTrayStatus.timeText} ${currentTrayStatus.isRunning ? '(計時中)' : '(已暫停)'}`,
            enabled: false,
        });
    }

    if (currentTrayStatus.intentionText) {
        menuItems.push({
            label: `今日心向：${currentTrayStatus.intentionText}`,
            click: () => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.show();
                    mainWindow.focus();
                    mainWindow.webContents.send('open-morning-modal');
                }
            }
        });
    }

    if (menuItems.length > 0) {
        menuItems.push({ type: 'separator' });
    }

    // Quick action: Start / Pause
    menuItems.push({
        label: currentTrayStatus.isRunning ? '暫停計時' : '開始計時',
        click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('tray-toggle-timer');
            }
        }
    });

    menuItems.push({
        label: '重設計時',
        click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('tray-reset-timer');
            }
        }
    });

    menuItems.push({
        label: '會議勿擾模式',
        type: 'checkbox',
        checked: Boolean(guardianSystemState.meetingManualMode),
        click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('tray-toggle-meeting');
            }
        }
    });

    menuItems.push({
        label: '夜間護眼模式',
        submenu: [
            {
                label: '純濾藍光（保留全彩）',
                type: 'radio',
                checked: currentTrayStatus.nightColorMode === 'warm-color',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('guardian-quick-action', {
                            type: 'set-night-mode',
                            mode: 'warm-color',
                        });
                    }
                },
            },
            {
                label: '柔彩減光（35% 低飽和）',
                type: 'radio',
                checked: currentTrayStatus.nightColorMode === 'soft-desat',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('guardian-quick-action', {
                            type: 'set-night-mode',
                            mode: 'soft-desat',
                        });
                    }
                },
            },
            {
                label: '漸進黑白（深夜戒律）',
                type: 'radio',
                checked: currentTrayStatus.nightColorMode === 'grayscale',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('guardian-quick-action', {
                            type: 'set-night-mode',
                            mode: 'grayscale',
                        });
                    }
                },
            },
            { type: 'separator' },
            {
                label: '全時立即濾藍光',
                type: 'checkbox',
                checked: Boolean(currentTrayStatus.alwaysWarmEnabled),
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('guardian-quick-action', {
                            type: 'toggle-always-warm',
                        });
                    }
                },
            },
            {
                label: '暫停變色 30 分鐘',
                type: 'checkbox',
                checked: Boolean(currentTrayStatus.colorSnoozed),
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('guardian-quick-action', {
                            type: 'toggle-color-snooze',
                        });
                    }
                },
            },
        ],
    });

    menuItems.push({
        label: `OLED 螢幕調暗 (${oledDimmerState.pureBlack ? '純黑無光' : `${oledDimmerState.percent}%`})`,
        type: 'checkbox',
        checked: Boolean(oledDimmerState.enabled),
        click: () => {
            oledDimmerState.enabled = !oledDimmerState.enabled;
            if (!oledDimmerState.enabled) {
                oledDimmerState.pureBlack = false;
            }
            syncDimmerWindows({
                noticeText: oledDimmerState.enabled
                    ? `螢幕調暗：${oledDimmerState.percent}% 遮罩`
                    : '',
            });
        }
    });

    menuItems.push({ type: 'separator' });

    const isWindowVisible = mainWindow && mainWindow.isVisible();
    menuItems.push({
        label: isWindowVisible ? '隱藏至系統列' : '顯示主視窗',
        click: () => {
            if (mainWindow) {
                if (mainWindow.isVisible()) {
                    mainWindow.hide();
                } else {
                    mainWindow.show();
                    mainWindow.focus();
                }
                refreshTrayMenu();
            }
        }
    });

    menuItems.push({ type: 'separator' });

    menuItems.push({
        label: '完全退出',
        click: () => {
            app.isQuiting = true;
            app.quit();
        }
    });

    return Menu.buildFromTemplate(menuItems);
}

// 建立系統列圖示 (Tray)
function createTray() {
    const iconPath = path.join(__dirname, 'icon.png');
    try {
        tray = new Tray(iconPath);
    } catch (e) {
        console.warn('Tray icon not found at', iconPath, e);
    }

    if (tray) {
        refreshTrayMenu();

        // 左鍵單擊切換/顯示主視窗
        tray.on('click', () => {
            if (mainWindow) {
                if (mainWindow.isVisible()) {
                    mainWindow.focus();
                } else {
                    mainWindow.show();
                    mainWindow.focus();
                }
                refreshTrayMenu();
            }
        });

        if (buildMenuOnDemand) {
            tray.on('right-click', () => {
                openTrayMenu = buildTrayMenu();
                tray.popUpContextMenu(openTrayMenu);
            });
        }

        // 雙擊切換顯示/隱藏
        tray.on('double-click', () => {
            if (mainWindow) {
                if (mainWindow.isVisible()) {
                    mainWindow.hide();
                } else {
                    mainWindow.show();
                    mainWindow.focus();
                }
                refreshTrayMenu();
            }
        });
    }
}

// 建立全螢幕置頂覆蓋視窗
function createOverlayWindow(mode, skipCount = 0) {
    if (overlayWindow) {
        const prev = overlayWindow;
        overlayWindow = null;
        if (!prev.isDestroyed()) prev.close();
    }

    const primaryDisplay = screen.getPrimaryDisplay();
    const { width, height } = primaryDisplay.workAreaSize;

    const createdOverlay = new BrowserWindow({
        width: width,
        height: height,
        x: 0,
        y: 0,
        fullscreen: true,
        alwaysOnTop: true,
        frame: false,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        minimizable: false,
        closable: true,
        focusable: true,
        webPreferences: {
            preload: path.join(__dirname, 'overlay-preload.cjs'),
            nodeIntegration: false,
            contextIsolation: true,
        },
        backgroundColor: '#0b0b0e',
    });
    overlayWindow = createdOverlay;

    createdOverlay.setAlwaysOnTop(true, 'screen-saver');
    if (!isTestProfile && typeof createdOverlay.setContentProtection === 'function') {
        createdOverlay.setContentProtection(Boolean(guardianSystemState.meetingManualMode || guardianSystemState.micOrCamActive));
    }

    const overlayPath = path.join(__dirname, 'overlay.html');
    hardenWebContents(createdOverlay, NORMALIZED_OVERLAY_URL);
    createdOverlay.loadFile(overlayPath, {
        query: { mode: mode || 'focus', skipCount: String(skipCount || 0) }
    });

    createdOverlay.on('closed', () => {
        if (overlayWindow === createdOverlay) {
            overlayWindow = null;
        }
    });
}

// 建立 20-20-20 護眼提醒小視窗 (角落浮動)
function clearEyeReminderAutoCloseTimer() {
    if (eyeReminderAutoCloseTimer) {
        clearTimeout(eyeReminderAutoCloseTimer);
        eyeReminderAutoCloseTimer = null;
    }
}

function createEyeReminder() {
    clearEyeReminderAutoCloseTimer();
    if (eyeReminderWindow) {
        const prev = eyeReminderWindow;
        eyeReminderWindow = null;
        if (!prev.isDestroyed()) prev.close();
    }

    const targetDisplay =
        screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
    const { x: areaX, y: areaY, width, height } = targetDisplay.workArea;

    const winWidth = 360;
    const winHeight = 200;
    const margin = 20;

    const createdEyeWin = new BrowserWindow({
        width: winWidth,
        height: winHeight,
        x: areaX + width - winWidth - margin,
        y: areaY + height - winHeight - margin,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        focusable: false,
        hasShadow: false,
        webPreferences: {
            preload: path.join(__dirname, 'eye-reminder-preload.cjs'),
            nodeIntegration: false,
            contextIsolation: true,
        },
    });
    eyeReminderWindow = createdEyeWin;

    createdEyeWin.setAlwaysOnTop(true, 'floating');
    if (!isTestProfile && typeof createdEyeWin.setContentProtection === 'function') {
        createdEyeWin.setContentProtection(Boolean(guardianSystemState.meetingManualMode || guardianSystemState.micOrCamActive));
    }

    const reminderPath = path.join(__dirname, 'eye-reminder.html');
    hardenWebContents(createdEyeWin, NORMALIZED_EYE_URL);
    setTimeout(() => {
        if (createdEyeWin && !createdEyeWin.isDestroyed()) {
            createdEyeWin.loadFile(reminderPath);
        }
    }, 60);

    createdEyeWin.on('closed', () => {
        if (eyeReminderWindow === createdEyeWin) {
            eyeReminderWindow = null;
            clearEyeReminderAutoCloseTimer();
        }
    });

    // Auto-close after 25 seconds (20s countdown + buffer)
    eyeReminderAutoCloseTimer = setTimeout(() => {
        eyeReminderAutoCloseTimer = null;
        if (!createdEyeWin.isDestroyed()) {
            createdEyeWin.close();
        }
        if (eyeReminderWindow === createdEyeWin) {
            eyeReminderWindow = null;
        }
    }, 25000);
}

// 當 Electron 完成初始化時
app.whenReady().then(() => {
    // 設定開機自動啟動（僅在真正打包成安裝版時啟用，避免在開發環境把 node_modules 中的 electron.exe 註冊到 Windows 開機自啟）
    if (app.isPackaged) {
        app.setLoginItemSettings({
            openAtLogin: true,
            path: app.getPath('exe'),
        });
    }

    createWindow();
    createTray();
    checkWindowsMeetingActivity();
    if (!isTestProfile) {
        meetingPollTimer = setInterval(checkWindowsMeetingActivity, 10000);
        registerOledDimmerShortcuts();
    }

    const handleDisplayChange = () => {
        if (!oledDimmerState.enabled) return;
        closeDimmerWindows();
        syncDimmerWindows();
    };
    screen.on('display-added', handleDisplayChange);
    screen.on('display-removed', handleDisplayChange);
    screen.on('display-metrics-changed', handleDisplayChange);

    // Pause before sleep so an overdue renderer tick cannot complete a session on wake.
    powerMonitor.on('suspend', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('system-suspended');
        }
        closeBreakGlowWindows();
    });

    // 監聽系統從休眠/睡眠恢復事件
    // 如果恢復時 overlay 還在，自動關閉並通知 renderer
    powerMonitor.on('resume', () => {
        console.log('[PowerMonitor] System resumed from sleep/hibernate');
        if (overlayWindow) {
            console.log('[PowerMonitor] Closing lingering overlay window');
            // Notify main renderer that rest is complete before closing
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('overlay-action', 'rest-complete');
            }
            const prev = overlayWindow;
            overlayWindow = null;
            if (!prev.isDestroyed()) prev.close();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('system-resumed');
        }
    });

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        } else if (mainWindow && !mainWindow.isVisible()) {
            mainWindow.show();
        }
    });
});

app.on('before-quit', (event) => {
    app.isQuiting = true;
    clearMatrixAnimTimer();
    clearEyeReminderAutoCloseTimer();
    meetingProbeSeq += 1;
    meetingCheckInFlight = false;
    if (meetingPollTimer) {
        clearInterval(meetingPollTimer);
        meetingPollTimer = null;
    }
    if (meetingChildProc && !meetingChildProc.killed) {
        try {
            meetingChildProc.kill();
        } catch (_) {
            // ignore
        }
        meetingChildProc = null;
    }
    clearIslandGhostTimers();
    closeBreakGlowWindows();
    closeDimmerWindows();
    if (!isTestProfile) {
        try {
            globalShortcut.unregisterAll();
        } catch (_) {
            // ignore shortcut cleanup errors
        }
    }

    if (magWorker && !magCleanupComplete) {
        event.preventDefault();
        magCleanupComplete = true;
        shutdownMagWorker().finally(() => {
            app.quit();
        });
    }
});

// 當所有視窗都關閉時
app.on('window-all-closed', () => {
    closeBreakGlowWindows();
    closeDimmerWindows();
    if (!isTestProfile) {
        try {
            globalShortcut.unregisterAll();
        } catch (_) {
            // ignore
        }
    }
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

// 建立全螢幕置頂休息四周光暈視窗 (多螢幕支援、滑鼠完全穿透)
function formatDurationText(durationMs, mode) {
    const fallbackMs = mode === 'longBreak' ? 15 * 60000 : 5 * 60000;
    const ms = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : fallbackMs;
    const totalSec = Math.floor(ms / 1000);
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    return `${mins}:${secs}`;
}

function createBreakGlowWindows(params = {}) {
    closeBreakGlowWindows();

    const mode = params?.mode === 'longBreak' ? 'longBreak' : 'shortBreak';
    lastBreakGlowData = {
        timeText: formatDurationText(params?.durationMs, mode),
        percent: 0,
        mode,
        warning: false,
    };

    const displays = screen.getAllDisplays();
    const glowPath = path.join(__dirname, 'break-glow.html');

    displays.forEach((display) => {
        const { x, y, width, height } = display.bounds;
        const glowWin = new BrowserWindow({
            x,
            y,
            width,
            height,
            frame: false,
            transparent: true,
            alwaysOnTop: true,
            skipTaskbar: true,
            resizable: false,
            movable: false,
            focusable: false,
            hasShadow: false,
            backgroundColor: '#00000000',
            webPreferences: {
                preload: path.join(__dirname, 'glow-preload.cjs'),
                nodeIntegration: false,
                contextIsolation: true,
            },
        });

        // 設為 screen-saver 等級置頂，確保在工作視窗之上呈現氛圍
        glowWin.setAlwaysOnTop(true, 'screen-saver');
        // 關鍵：開啟完全滑鼠穿透，使用者點擊、滾動不被光暈阻擋
        glowWin.setIgnoreMouseEvents(true, { forward: true });
        if (!isTestProfile && typeof glowWin.setContentProtection === 'function') {
            glowWin.setContentProtection(Boolean(guardianSystemState.meetingManualMode || guardianSystemState.micOrCamActive));
        }

        hardenWebContents(glowWin, NORMALIZED_GLOW_URL);
        glowWin.webContents.once('did-finish-load', () => {
            if (!glowWin.isDestroyed()) {
                glowWin.webContents.send('glow-tick', lastBreakGlowData);
            }
        });
        glowWin.loadFile(glowPath);

        glowWin.on('closed', () => {
            const idx = breakGlowWindows.indexOf(glowWin);
            if (idx !== -1) {
                breakGlowWindows.splice(idx, 1);
            }
        });

        breakGlowWindows.push(glowWin);
    });
}

// 關閉所有螢幕的休息光暈視窗
function closeBreakGlowWindows() {
    // Detach first: each window's closed listener also removes it from the live list.
    const windowsToClose = breakGlowWindows;
    breakGlowWindows = [];
    windowsToClose.forEach((win) => {
        if (win && !win.isDestroyed()) {
            win.close();
        }
    });
}

// 同步倒數時間資訊給所有光暈視窗
function updateBreakGlowTime(data) {
    if (data && typeof data === 'object') {
        lastBreakGlowData = { ...lastBreakGlowData, ...data };
    }
    breakGlowWindows.forEach((win) => {
        if (win && !win.isDestroyed()) {
            win.webContents.send('glow-tick', lastBreakGlowData);
        }
    });
}

// ── OLED 螢幕調暗覆蓋窗（支援多螢幕、滑鼠完全穿透、截圖保護排除） ──
function clearPureBlackTimer() {
    if (pureBlackTimer) {
        clearTimeout(pureBlackTimer);
        pureBlackTimer = null;
    }
}

function closeDimmerWindows() {
    clearPureBlackTimer();
    const windowsToClose = dimmerWindows;
    dimmerWindows = [];
    windowsToClose.forEach((win) => {
        if (win && !win.isDestroyed()) {
            win.close();
        }
    });
}

function pushDimmerUpdate(opacity, noticeText = '') {
    lastDimmerData = { opacity, noticeText };
    dimmerWindows.forEach((win) => {
        if (win && !win.isDestroyed()) {
            win.webContents.send('dimmer-update', lastDimmerData);
        }
    });
}

function createDimmerWindows() {
    closeDimmerWindows();
    const displays = screen.getAllDisplays();

    displays.forEach((display) => {
        const { x, y, width, height } = display.bounds;
        const win = new BrowserWindow({
            x,
            y,
            width,
            height,
            frame: false,
            transparent: true,
            alwaysOnTop: true,
            skipTaskbar: true,
            resizable: false,
            movable: false,
            focusable: false,
            hasShadow: false,
            backgroundColor: '#00000000',
            webPreferences: {
                preload: path.join(__dirname, 'dimmer-preload.cjs'),
                nodeIntegration: false,
                contextIsolation: true,
            },
        });

        win.setAlwaysOnTop(true, 'screen-saver');
        win.setIgnoreMouseEvents(true, { forward: true });
        if (typeof win.setContentProtection === 'function') {
            win.setContentProtection(true);
        }

        hardenWebContents(win, NORMALIZED_DIMMER_URL);
        win.webContents.once('did-finish-load', () => {
            if (!win.isDestroyed()) {
                win.webContents.send('dimmer-update', lastDimmerData);
            }
        });
        win.loadFile(path.join(__dirname, 'dimmer.html'));

        win.on('closed', () => {
            const idx = dimmerWindows.indexOf(win);
            if (idx !== -1) {
                dimmerWindows.splice(idx, 1);
            }
        });

        dimmerWindows.push(win);
    });
}

function syncDimmerWindows({ noticeText = '' } = {}) {
    clearPureBlackTimer();

    if (!oledDimmerState.enabled) {
        closeDimmerWindows();
    } else {
        if (dimmerWindows.length === 0) {
            createDimmerWindows();
        }

        if (oledDimmerState.pureBlack) {
            pushDimmerUpdate(0.92, noticeText || 'OLED 純黑模式 · 按 Ctrl+Alt+0 或 Ctrl+Alt+B 恢復');
            pureBlackTimer = setTimeout(() => {
                pureBlackTimer = null;
                if (oledDimmerState.enabled && oledDimmerState.pureBlack) {
                    pushDimmerUpdate(1, '');
                }
            }, 2000);
        } else {
            pushDimmerUpdate(oledDimmerState.percent / 100, noticeText);
        }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('oled-dimmer-changed', { ...oledDimmerState });
    }
    refreshTrayMenu();
}

function registerOledDimmerShortcuts() {
    const safeRegister = (accelerator, handler) => {
        try {
            globalShortcut.register(accelerator, handler);
        } catch (_) {
            // ignore hotkey conflicts
        }
    };

    safeRegister('CommandOrControl+Alt+0', () => {
        oledDimmerState.enabled = !oledDimmerState.enabled;
        if (!oledDimmerState.enabled) {
            oledDimmerState.pureBlack = false;
        }
        syncDimmerWindows({
            noticeText: oledDimmerState.enabled
                ? `螢幕調暗：${oledDimmerState.percent}% 遮罩`
                : '',
        });
    });

    safeRegister('CommandOrControl+Alt+Up', () => {
        if (oledDimmerState.enabled && oledDimmerState.pureBlack) {
            oledDimmerState.pureBlack = false;
            syncDimmerWindows({ noticeText: `螢幕調暗：${oledDimmerState.percent}% 遮罩` });
            return;
        }
        oledDimmerState.enabled = true;
        oledDimmerState.pureBlack = false;
        oledDimmerState.percent = Math.max(10, oledDimmerState.percent - 5);
        syncDimmerWindows({ noticeText: `螢幕調暗：${oledDimmerState.percent}% 遮罩` });
    });

    safeRegister('CommandOrControl+Alt+Down', () => {
        oledDimmerState.enabled = true;
        oledDimmerState.pureBlack = false;
        oledDimmerState.percent = Math.min(92, oledDimmerState.percent + 5);
        const capHint = oledDimmerState.percent >= 92 ? '（一般安全上限 92%）' : '';
        syncDimmerWindows({ noticeText: `螢幕調暗：${oledDimmerState.percent}% 遮罩${capHint}` });
    });

    safeRegister('CommandOrControl+Alt+B', () => {
        if (oledDimmerState.enabled && oledDimmerState.pureBlack) {
            oledDimmerState.pureBlack = false;
            syncDimmerWindows({ noticeText: `螢幕調暗：${oledDimmerState.percent}% 遮罩` });
            return;
        }
        oledDimmerState.enabled = true;
        oledDimmerState.pureBlack = true;
        syncDimmerWindows();
    });

    safeRegister('CommandOrControl+Alt+N', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('guardian-quick-action', {
                type: 'cycle-night-mode',
            });
        }
    });
}

// -- IPC 處理區 --

ipcMain.handle('start-break-glow', (event, params) => {
    if (!isTrustedMainSender(event)) return false;
    createBreakGlowWindows(params);
    return true;
});

ipcMain.handle('stop-break-glow', (event) => {
    if (!isTrustedMainSender(event)) return false;
    closeBreakGlowWindows();
    return true;
});

ipcMain.handle('update-break-glow', (event, data) => {
    if (!isTrustedMainSender(event)) return false;
    updateBreakGlowTime(data);
    return true;
});

ipcMain.handle('notify-break-completed', (event) => {
    if (!isTrustedMainSender(event)) return false;
    closeBreakGlowWindows();
    if (mainWindow) {
        if (!mainWindow.isVisible()) {
            mainWindow.show();
        }
        mainWindow.focus();
        // 閃爍 Windows 工作列以溫柔提示使用者已休息完畢
        if (typeof mainWindow.flashFrame === 'function') {
            mainWindow.flashFrame(true);
        }
    }
    return true;
});

ipcMain.handle('show-overlay', (event, { mode, skipCount } = {}) => {
    if (!isTrustedMainSender(event)) return false;
    createOverlayWindow(mode, skipCount);
    return true;
});

ipcMain.handle('show-eye-reminder', (event) => {
    if (!isTrustedMainSender(event)) return false;
    createEyeReminder();
    return true;
});

ipcMain.handle('close-eye-reminder', (event) => {
    if (!isTrustedWindowSender(event, eyeReminderWindow, NORMALIZED_EYE_URL) && !isTrustedMainSender(event)) {
        return false;
    }
    clearEyeReminderAutoCloseTimer();
    if (eyeReminderWindow) {
        const prev = eyeReminderWindow;
        eyeReminderWindow = null;
        if (!prev.isDestroyed()) prev.close();
    }
    return true;
});

ipcMain.handle('close-overlay', (event) => {
    if (!isTrustedWindowSender(event, overlayWindow, NORMALIZED_OVERLAY_URL) && !isTrustedMainSender(event)) {
        return false;
    }
    if (overlayWindow) {
        overlayWindow.close();
        overlayWindow = null;
    }
    return true;
});

ipcMain.handle('overlay-action', (event, action) => {
    if (!isTrustedWindowSender(event, overlayWindow, NORMALIZED_OVERLAY_URL)) return false;
    if (mainWindow) {
        mainWindow.webContents.send('overlay-action', action);
    }
    return true;
});

ipcMain.handle('set-compact', (event, island) => {
    if (!isTrustedMainSender(event)) return false;
    return setWidgetShape(island === true);
});

ipcMain.handle('hide-window', (event) => {
    if (!isTrustedMainSender(event)) return false;
    if (mainWindow) {
        mainWindow.hide();
        refreshTrayMenu();
    }
    return true;
});

ipcMain.handle('update-tray-status', (event, status) => {
    if (!isTrustedMainSender(event)) return false;
    if (status && typeof status === 'object') {
        if (typeof status.timeText === 'string') currentTrayStatus.timeText = status.timeText.slice(0, 16);
        if (['focus', 'shortBreak', 'longBreak'].includes(status.mode)) currentTrayStatus.mode = status.mode;
        if (typeof status.isRunning === 'boolean') currentTrayStatus.isRunning = status.isRunning;
        if (typeof status.intentionText === 'string') currentTrayStatus.intentionText = status.intentionText.slice(0, 40);
        if (['grayscale', 'soft-desat', 'warm-color'].includes(status.nightColorMode)) {
            currentTrayStatus.nightColorMode = status.nightColorMode;
        }
        if (typeof status.alwaysWarmEnabled === 'boolean') {
            currentTrayStatus.alwaysWarmEnabled = status.alwaysWarmEnabled;
        }
        if (typeof status.colorSnoozed === 'boolean') {
            currentTrayStatus.colorSnoozed = status.colorSnoozed;
        }
        if (typeof status.circadianLabel === 'string') {
            currentTrayStatus.circadianLabel = status.circadianLabel.slice(0, 60);
        }
        if (typeof status.meetingManualMode === 'boolean') {
            guardianSystemState.meetingManualMode = status.meetingManualMode;
        }
        refreshTrayMenu();
    }
    return true;
});

ipcMain.handle('sync-guardian-color', (event, payload) => {
    if (!isTrustedMainSender(event)) return false;
    if (!payload || typeof payload !== 'object') return false;
    if (typeof payload.saturation === 'number' && Number.isFinite(payload.saturation)) {
        guardianSystemState.saturation = Math.min(1, Math.max(0, payload.saturation));
    }
    if (typeof payload.warmth === 'number' && Number.isFinite(payload.warmth)) {
        guardianSystemState.warmth = Math.min(1, Math.max(0, payload.warmth));
    }
    if (typeof payload.brightness === 'number' && Number.isFinite(payload.brightness)) {
        guardianSystemState.brightness = Math.min(1, Math.max(0.2, payload.brightness));
    }
    if (typeof payload.phase === 'string') guardianSystemState.phase = payload.phase.slice(0, 32);
    if (typeof payload.meetingManualMode === 'boolean') {
        guardianSystemState.meetingManualMode = payload.meetingManualMode;
    }
    if (Array.isArray(payload.matrix) && payload.matrix.length === 25) {
        applyWindowsColorMatrix(payload.matrix);
    }
    return true;
});

ipcMain.handle('get-system-telemetry', (event) => {
    if (!isTrustedMainSender(event)) return null;
    if (guardianSystemState.qaMicOverride !== null) {
        guardianSystemState.micOrCamActive = Boolean(guardianSystemState.qaMicOverride);
    }
    return {
        idleSeconds: getSystemIdleSeconds(),
        micOrCamActive: Boolean(guardianSystemState.micOrCamActive),
        islandGhost: Boolean(guardianSystemState.islandGhost),
        islandAnchor: guardianSystemState.islandAnchor,
        colorState: {
            saturation: guardianSystemState.saturation,
            warmth: guardianSystemState.warmth,
            brightness: guardianSystemState.brightness,
            phase: guardianSystemState.phase,
        },
    };
});

ipcMain.handle('set-qa-telemetry-override', (event, overrides) => {
    if (!isTrustedMainSender(event)) return false;
    if (!isTestProfile && !isDev) return false;
    meetingProbeSeq += 1;
    meetingCheckInFlight = false;
    if (!overrides || typeof overrides !== 'object') {
        guardianSystemState.qaIdleOverride = null;
        guardianSystemState.qaMicOverride = null;
        guardianSystemState.micOrCamActive = false;
        return true;
    }
    if ('idleSeconds' in overrides) {
        guardianSystemState.qaIdleOverride =
            typeof overrides.idleSeconds === 'number' && Number.isFinite(overrides.idleSeconds)
                ? overrides.idleSeconds
                : null;
    }
    if ('micOrCamActive' in overrides) {
        guardianSystemState.qaMicOverride =
            typeof overrides.micOrCamActive === 'boolean' ? overrides.micOrCamActive : null;
        if (guardianSystemState.qaMicOverride !== null) {
            guardianSystemState.micOrCamActive = guardianSystemState.qaMicOverride;
        }
    }
    return true;
});

ipcMain.handle('dodge-island', (event) => {
    if (!isTrustedMainSender(event)) return null;
    return dodgeIslandWindow();
});

ipcMain.handle('set-island-ghost', (event, enabled) => {
    if (!isTrustedMainSender(event)) return false;
    return setIslandGhostState(enabled === true);
});

ipcMain.handle('set-oled-dimmer', (event, payload) => {
    if (!isTrustedMainSender(event)) return null;
    if (payload && typeof payload === 'object') {
        if (typeof payload.percent === 'number' && Number.isFinite(payload.percent)) {
            oledDimmerState.percent = Math.min(92, Math.max(10, Math.round(payload.percent)));
        }
        if (typeof payload.enabled === 'boolean') {
            oledDimmerState.enabled = payload.enabled;
        }
        if (typeof payload.pureBlack === 'boolean') {
            oledDimmerState.pureBlack = payload.pureBlack;
        }
        if (!oledDimmerState.enabled) {
            oledDimmerState.pureBlack = false;
        }
        const noticeText = typeof payload.noticeText === 'string' ? payload.noticeText.slice(0, 80) : '';
        syncDimmerWindows({ noticeText });
    }
    return { ...oledDimmerState };
});

ipcMain.handle('get-oled-dimmer', (event) => {
    if (!isTrustedMainSender(event)) return null;
    return { ...oledDimmerState };
});
