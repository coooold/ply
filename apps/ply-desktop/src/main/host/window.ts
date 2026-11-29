import { join } from 'node:path';
import { app, BrowserWindow, dialog, nativeTheme } from 'electron';
import devIcon from '@/assets/images/ply/ply-dev.png?asset';
import { desktopHostEvents } from '@core/features/workbench/node';
import { PRODUCT_NAME } from '@core/primitives/app-identity/api/app-identity';
import type { Theme } from '@core/primitives/app-settings/api';
import { taskWindowUrl } from '@core/primitives/desktop-host/api/task-window';
import { recordWindowVisible } from '@main/bootstrap/core/boot-report';
import { reportBootSuccessSignal } from '@main/bootstrap/core/boot-status';
import {
  isShutdownInProgress,
  shouldAllowWindowClose,
  watchWindow,
} from '@main/bootstrap/shutdown';
import { browserWebContentsRegistry } from '@main/host/browser/browser-webcontents-registry';
import {
  hardenBrowserWebviewPreferences,
  stripBrowserWebviewParams,
  validateBrowserWebviewAttach,
} from '@main/host/browser/webview-security';
import { registerExternalLinkHandlers } from '@main/host/externalLinks';
import { log } from '@main/lib/logger';
import { APP_ORIGIN } from './protocol';
import { createTaskWindowRegistry } from './task-window-registry';
import { getWindowTheme, setWindowTheme } from './window-theme';

let mainWindow: BrowserWindow | null = null;

export function applyNativeTheme(theme: Theme): void {
  const { background, polarity } = setWindowTheme(theme);
  nativeTheme.themeSource = polarity;
  for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(background);
  // The setting is already persisted. Other task windows refresh their own theme query.
  desktopHostEvents.emit(undefined, { type: 'theme-changed' });
}

function getRendererUrl(): string {
  return import.meta.env.DEV ? process.env.ELECTRON_RENDERER_URL! : `${APP_ORIGIN}/index.html`;
}

function createWorkbenchWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 700,
    minHeight: 500,
    title: PRODUCT_NAME,
    // Before the DB is ready this uses the default theme; the renderer's
    // paint cache takes over as soon as the splash HTML parses. Task windows
    // opened afterward already have the selected theme.
    backgroundColor: getWindowTheme().background,
    // In production, electron-builder injects the icon from the app bundle.
    ...(import.meta.env.DEV && { icon: devIcon }),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Required for ESM preload scripts (.mjs)
      sandbox: false,
      // Allow using <webview> in renderer for in‑app browser pane.
      // The webview runs in a separate process; nodeIntegration remains disabled.
      webviewTag: true,
      // app.getAppPath() is stable regardless of which output chunk this module
      // lands in after code splitting. Preload is built to out/preload/index.mjs.
      preload: join(app.getAppPath(), 'out', 'preload', 'index.mjs'),
    },
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 10, y: 10 },
          acceptFirstMouse: true,
        }
      : {}),
    // Linux: go fully frameless and draw our own window controls in the
    // renderer (see WindowControls). Electron's native titleBarOverlay is
    // experimental/inconsistent across desktop environments, so we avoid it —
    // this mirrors how VSCode handles its custom title bar on Linux.
    ...(process.platform === 'linux' ? { frame: false } : {}),
    show: false,
  });
  if (process.platform !== 'darwin') window.setMenuBarVisibility(false);
  registerBrowserWebviewHandlers(window);
  return window;
}

const taskWindows = createTaskWindowRegistry({
  create() {
    if (isShutdownInProgress()) throw new Error('应用正在退出，无法打开任务窗口。');
    const window = createWorkbenchWindow();
    window.webContents.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning',
        message: '此任务窗口还有未保存的更改。',
        buttons: ['继续编辑', '放弃更改'],
        defaultId: 0,
        cancelId: 0,
      });
      // Electron requires preventDefault here to override the renderer veto.
      if (choice === 1) event.preventDefault();
    });
    return window;
  },
  async load(window, target) {
    const url = taskWindowUrl(getRendererUrl(), target);
    registerExternalLinkHandlers(window, url, { lockToRenderer: true });
    await window.loadURL(url);
  },
});

export const openTaskWindow = taskWindows.open;

export function createMainWindow(): BrowserWindow {
  mainWindow = createWorkbenchWindow();
  watchWindow(mainWindow);
  mainWindow.webContents.once('did-finish-load', () => {
    log.info('boot-timeline', {
      mark: 'window-did-finish-load',
      sinceProcessStartMs: Date.now() - (process.getCreationTime() ?? Date.now()),
    });
    // One of the two boot success signals; the crash-loop marker clears only
    // when the backend chain has also finished (see boot-status).
    reportBootSuccessSignal('window-load');
  });

  const rendererUrl = getRendererUrl();
  // Route anything outside the renderer origin through the external-link flow.
  registerExternalLinkHandlers(mainWindow, rendererUrl);
  void mainWindow.loadURL(rendererUrl);

  // Window-first: show immediately with the theme-matching background instead
  // of waiting for ready-to-show. For a module-script page, ready-to-show only
  // fires once the whole renderer bundle has evaluated (DOMContentLoaded waits
  // on deferred scripts), which would hide the window — and the splash — for
  // the full renderer load. Electron's own guidance for complex apps is to
  // show immediately with a backgroundColor; the static splash in index.html
  // paints on top as soon as the HTML parses.
  mainWindow.show();
  const windowVisibleMs = Date.now() - (process.getCreationTime() ?? Date.now());
  log.info('boot-timeline', { mark: 'window-visible', sinceProcessStartMs: windowVisibleMs });
  recordWindowVisible(windowVisibleMs);

  // Diagnostic only (the window is already visible): marks when the renderer
  // produced its first full frame.
  mainWindow.once('ready-to-show', () => {
    log.info('boot-timeline', {
      mark: 'window-ready-to-show',
      sinceProcessStartMs: Date.now() - (process.getCreationTime() ?? Date.now()),
    });
  });

  mainWindow.on('focus', () => {
    if (typeof mainWindow?.setWindowButtonVisibility === 'function') {
      mainWindow.setWindowButtonVisibility(true);
    }
  });

  mainWindow.on('close', (event) => {
    if (shouldAllowWindowClose()) return;
    event.preventDefault();
    if (isShutdownInProgress()) return;
    mainWindow?.hide();
  });

  // Keep the renderer's custom window controls (Linux) in sync with the
  // actual maximize state so the maximize/restore icon stays correct.
  mainWindow.on('maximize', () => {
    desktopHostEvents.emit(undefined, { type: 'window-maximize-changed', maximized: true });
  });
  mainWindow.on('unmaximize', () => {
    desktopHostEvents.emit(undefined, { type: 'window-maximize-changed', maximized: false });
  });

  // Cleanup reference on close
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

export function showMainWindow(): BrowserWindow {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createMainWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  if (process.platform === 'darwin') {
    app.focus({ steal: true });
  } else {
    app.focus();
  }
  win.focus();
  return win;
}

export function isAppFocused(): boolean {
  const windows = BrowserWindow.getAllWindows();
  return windows.some((window) => !window.isDestroyed() && window.isFocused());
}

export function focusAppFromNotification(): BrowserWindow | null {
  const win = getMainWindow();
  if (!win || win.isDestroyed()) return null;
  return showMainWindow();
}

function registerBrowserWebviewHandlers(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const validation = validateBrowserWebviewAttach(
      params,
      browserWebContentsRegistry.registeredPartitions
    );
    if (!validation.ok) {
      event.preventDefault();
      log.warn('Denied browser webview attachment', { reason: validation.reason });
      return;
    }

    hardenBrowserWebviewPreferences(webPreferences);
    stripBrowserWebviewParams(params);
  });

  win.webContents.on('did-attach-webview', (_event, webContents) => {
    if (!browserWebContentsRegistry.handleWebviewAttached(webContents)) {
      log.warn('Closed webview without a registered browser session');
    }
  });
}
