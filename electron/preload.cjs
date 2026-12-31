const { contextBridge, ipcRenderer, webUtils } = require("electron")

const EVENTS = new Set(["progress", "open-path", "shell-action", "edited"])

contextBridge.exposeInMainWorld("sevenZip", {
  call: (name, payload, jobId) => ipcRenderer.invoke("call", name, payload, jobId),
  cancel: (jobId) => ipcRenderer.send("cancel", jobId),
  pathForFile: (file) => webUtils.getPathForFile(file),
  on: (event, listener) => {
    if (!EVENTS.has(event)) throw new Error(`Unknown event: ${event}`)
    const handler = (_e, data) => listener(data)
    ipcRenderer.on(event, handler)
    return () => ipcRenderer.off(event, handler)
  },
})
