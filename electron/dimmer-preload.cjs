const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dimmerAPI', {
    onUpdate: (callback) => {
        const listener = (event, data) => callback(data);
        ipcRenderer.on('dimmer-update', listener);
        return () => ipcRenderer.removeListener('dimmer-update', listener);
    },
});
