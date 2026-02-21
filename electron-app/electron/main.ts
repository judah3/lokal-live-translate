import { app, BrowserWindow, ipcMain, Menu } from "electron";
import path from "node:path";
import { AudioServiceProcess } from "./process/audioService";
import { PythonEngineProcess } from "./process/pythonEngine";

let mainWindow: BrowserWindow | null = null;

const runtimeRoot = path.join(process.resourcesPath, "runtime");
const repoRoot = path.resolve(__dirname, "../../..");
const python = new PythonEngineProcess({
  workingDir: app.isPackaged ? path.join(runtimeRoot, "python-engine") : path.join(repoRoot, "python-engine")
});

const audio = new AudioServiceProcess(
  app.isPackaged
    ? {
        executablePath: path.join(runtimeRoot, "audio-service", "AudioCaptureService.exe")
      }
    : {
        projectPath: path.join(repoRoot, "audio-service-csharp", "src", "AudioCaptureService.csproj")
      }
);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 980,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js")
    }
  });
  mainWindow.setMenuBarVisibility(false);

  if (process.env.NODE_ENV === "development") {
    void mainWindow.loadURL("http://localhost:5173");
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    void mainWindow.loadFile(path.resolve(__dirname, "../dist/index.html"));
  }

  audio.onStatus((status) => {
    mainWindow?.webContents.send("audio:status", status);
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();

  ipcMain.handle("backend:start", async () => {
    await python.start();
    await audio.start();
  });

  ipcMain.handle("backend:stop", async () => {
    await audio.stop();
    await python.stop();
  });

  ipcMain.handle("audio:listDevices", async () => {
    return audio.listDevices();
  });

  ipcMain.handle("audio:startCapture", async (_event, args: { deviceId: string }) => {
    await audio.startCapture(args.deviceId);
  });

  ipcMain.handle("audio:stopCapture", async () => {
    await audio.stopCapture();
  });

  ipcMain.handle("engine:updateSettings", async (_event, settings) => {
    await python.sendControl({ type: "update_config", payload: settings });
  });

  ipcMain.handle("window:setAlwaysOnTop", async (_event, args: { enabled: boolean }) => {
    if (!mainWindow) {
      return;
    }
    const enabled = Boolean(args?.enabled);
    mainWindow.setAlwaysOnTop(enabled, "screen-saver");
    if (enabled) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", async () => {
  await audio.stop();
  await python.stop();
  if (process.platform !== "darwin") {
    app.quit();
  }
});
