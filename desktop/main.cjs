const { app, BrowserWindow, shell } = require("electron");

const APP_URL = "https://amrxxx835-sketch.github.io/smart-ai/";
const APP_ORIGIN = new URL(APP_URL).origin;

const FIREBASE_AUTH_HOSTS = new Set([
  "smart-ai-e41e0.firebaseapp.com",
  "accounts.google.com"
]);

function isAllowedAuthPopup(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" &&
      FIREBASE_AUTH_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function openExternal(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.startsWith("https://")) return;
  shell.openExternal(rawUrl).catch(() => {});
}

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 860,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0b1220",
    title: "Smart AI",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedAuthPopup(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true
          }
        }
      };
    }

    openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, navigationUrl) => {
    try {
      const target = new URL(navigationUrl);
      if (target.origin === APP_ORIGIN) return;
    } catch {
      // Reject invalid navigation URLs below.
    }

    event.preventDefault();
    openExternal(navigationUrl);
  });

  mainWindow.loadURL(APP_URL).catch((error) => {
    console.error("Smart AI could not load:", error);
  });

  return mainWindow;
}

app.setAppUserModelId("com.smartai.desktop");

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
