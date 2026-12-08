// The bridge the Restrodine screens use inside the Windows app (components/desktop.tsx in the web app).
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("restrodineDesktop", {
  version: "",
  status: () => ipcRenderer.invoke("rd:status"),
  syncNow: () => ipcRenderer.invoke("rd:sync"),
  scanPrinters: () => ipcRenderer.invoke("rd:scan-printers"),
  onStatus: (cb) => {
    const fn = (_e, s) => cb(s);
    ipcRenderer.on("rd:status", fn);
    return () => ipcRenderer.removeListener("rd:status", fn);
  },
});
