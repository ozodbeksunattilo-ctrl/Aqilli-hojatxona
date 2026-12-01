/** The only bridge between the React UI and the main process. */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('desktop', {
  rpc: (method: string, args: unknown[], token: string | null) => ipcRenderer.invoke('rpc', { method, args, token }),
  onLive: (cb: (topic: string) => void) => {
    const listener = (_e: unknown, topic: string) => cb(topic);
    ipcRenderer.on('live', listener);
    return () => ipcRenderer.removeListener('live', listener);
  },
});
