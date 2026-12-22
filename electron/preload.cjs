const { contextBridge, ipcRenderer } = require('electron');

// Store the wrapped listener so we can remove it later
let overlayActionListener = null;

// 安全地暴露 API 給渲染進程
contextBridge.exposeInMainWorld('electronAPI', {
    // 顯示全螢幕覆蓋通知
    showOverlay: (mode, skipCount = 0) => {
        return ipcRenderer.invoke('show-overlay', { mode, skipCount });
    },
    closeOverlay: () => {
        return ipcRenderer.invoke('close-overlay');
    },

    // 顯示 20-20-20 護眼提醒
    showEyeReminder: () => {
        return ipcRenderer.invoke('show-eye-reminder');
    },

    // 島嶼模式：把主視窗收成膠囊 (true) 或展開回完整卡片 (false)
    setCompact: (island) => {
        return ipcRenderer.invoke('set-compact', island === true);
    },

    // 隱藏主視窗至系統列
    hideWindow: () => {
        return ipcRenderer.invoke('hide-window');
    },

    // 啟動休息期間全螢幕四周漸層光暈 (支援點擊穿透)
    startBreakGlow: (params) => {
        return ipcRenderer.invoke('start-break-glow', params);
    },

    // 停止/關閉休息光暈
    stopBreakGlow: () => {
        return ipcRenderer.invoke('stop-break-glow');
    },

    // 更新休息光暈的剩餘時間
    updateBreakGlow: (data) => {
        return ipcRenderer.invoke('update-break-glow', data);
    },

    // 休息結束通知 (關閉光暈、喚醒置頂主視窗、閃爍工作列)
    notifyBreakCompleted: () => {
        return ipcRenderer.invoke('notify-break-completed');
    },

    // 監聽來自 Overlay 的動作
    onOverlayAction: (callback) => {
        // Remove previous listener if any, to prevent accumulation
        if (overlayActionListener) {
            ipcRenderer.removeListener('overlay-action', overlayActionListener);
        }
        overlayActionListener = (event, action) => callback(action);
        ipcRenderer.on('overlay-action', overlayActionListener);
    },

    // 移除 Overlay 動作監聽器
    removeOverlayAction: () => {
        if (overlayActionListener) {
            ipcRenderer.removeListener('overlay-action', overlayActionListener);
            overlayActionListener = null;
        }
    },

    onSystemSuspended: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('system-suspended', listener);
        return () => ipcRenderer.removeListener('system-suspended', listener);
    },

    // 監聽系統從休眠/睡眠喚醒
    onSystemResumed: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('system-resumed', listener);
        return () => {
            ipcRenderer.removeListener('system-resumed', listener);
        };
    },

    // 更新系統列 (Tray) 狀態資訊
    updateTrayStatus: (status) => {
        return ipcRenderer.invoke('update-tray-status', status);
    },

    // 監聽來自系統列快速操作 (開始/暫停/重置/會議模式)
    onTrayAction: (callback) => {
        const toggleListener = () => callback('toggle');
        const resetListener = () => callback('reset');
        const meetingListener = () => callback('toggle-meeting');
        ipcRenderer.on('tray-toggle-timer', toggleListener);
        ipcRenderer.on('tray-reset-timer', resetListener);
        ipcRenderer.on('tray-toggle-meeting', meetingListener);
        return () => {
            ipcRenderer.removeListener('tray-toggle-timer', toggleListener);
            ipcRenderer.removeListener('tray-reset-timer', resetListener);
            ipcRenderer.removeListener('tray-toggle-meeting', meetingListener);
        };
    },

    // Guardian 系統色彩、閒置偵測、會議偵測與島嶼閃避/穿透
    syncGuardianColor: (payload) => {
        return ipcRenderer.invoke('sync-guardian-color', payload);
    },
    getSystemTelemetry: () => {
        return ipcRenderer.invoke('get-system-telemetry');
    },
    setQaTelemetryOverride: (overrides) => {
        return ipcRenderer.invoke('set-qa-telemetry-override', overrides);
    },
    dodgeIsland: () => {
        return ipcRenderer.invoke('dodge-island');
    },
    setIslandGhost: (enabled) => {
        return ipcRenderer.invoke('set-island-ghost', enabled === true);
    },
    onIslandGhostChanged: (callback) => {
        const listener = (event, ghost) => callback(ghost);
        ipcRenderer.on('island-ghost-changed', listener);
        return () => ipcRenderer.removeListener('island-ghost-changed', listener);
    },

    // OLED 螢幕調暗控制
    setOledDimmer: (payload) => {
        return ipcRenderer.invoke('set-oled-dimmer', payload);
    },
    getOledDimmer: () => {
        return ipcRenderer.invoke('get-oled-dimmer');
    },
    onOledDimmerChanged: (callback) => {
        const listener = (event, state) => callback(state);
        ipcRenderer.on('oled-dimmer-changed', listener);
        return () => ipcRenderer.removeListener('oled-dimmer-changed', listener);
    },

    // 監聽來自系統列或快捷鍵的護眼色彩模式快速切換
    onGuardianQuickAction: (callback) => {
        const listener = (event, action) => callback(action);
        ipcRenderer.on('guardian-quick-action', listener);
        return () => ipcRenderer.removeListener('guardian-quick-action', listener);
    },

    // 監聽從系統列點擊開啟晨間心向
    onOpenMorningModal: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('open-morning-modal', listener);
        return () => {
            ipcRenderer.removeListener('open-morning-modal', listener);
        };
    },

    // 主視窗實際顯示/隱藏 (系統列、最小化)；僅用於暫停看不見的裝飾動畫，計時不受影響
    onWindowVisibility: (callback) => {
        const listener = (event, visible) => callback(visible);
        ipcRenderer.on('window-visibility', listener);
        return () => ipcRenderer.removeListener('window-visibility', listener);
    },

    // 檢查是否在 Electron 環境中
    isElectron: true,
});
