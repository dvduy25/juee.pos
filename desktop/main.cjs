'use strict';

const { app, BrowserWindow, dialog, Menu, session, shell } = require('electron');
const { fork } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { systemEnvironment } = require('./system-environment.cjs');

const name = 'JUEE POS Offline';
app.setName(name);
app.setPath('userData', path.join(app.getPath('appData'), name));
const data = path.join(app.getPath('userData'), 'pos');
let window, origin, service, quitting = false;

function local(url) {
  try { return !!origin && new URL(url).origin === origin; } catch { return false; }
}

function openExternal(url) {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

function protect(contents) {
  contents.on('will-navigate', (event, url) => {
    if (!local(url) && url !== 'about:blank') {
      event.preventDefault();
      openExternal(url);
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (local(url) || url === 'about:blank') return { action: 'allow' };
    openExternal(url);
    return { action: 'deny' };
  });
}

function showError(message) {
  if (quitting) return;
  dialog.showErrorBox('JUEE POS chưa sẵn sàng', message);
  app.quit();
}

async function openApp() {
  mkdirSync(data, { recursive: true, mode: 0o700 });
  window = new BrowserWindow({
    title: name, width: 1320, height: 860, minWidth: 640, minHeight: 500,
    backgroundColor: '#f5f2ff',
    icon: path.join(__dirname, 'mark.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await window.loadFile(path.join(__dirname, 'startup.html'));
  service = fork(path.join(__dirname, 'local-server.cjs'), [data, __dirname], {
    execPath: process.execPath, cwd: data, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...systemEnvironment(), ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
  });
  service.on('message', ({ type, value }) => {
    if (quitting || window.isDestroyed()) return;
    if (type === 'ready') {
      origin = value;
      void window.loadURL(origin + '/dashboard').catch(() => showError('Không mở được quầy bán hàng trên máy.'));
    } else if (type === 'status' && !origin) {
      void window.webContents.executeJavaScript(`document.getElementById('status').textContent = ${JSON.stringify(value)}`).catch(() => {});
    } else if (type === 'failed') {
      showError(value);
    }
  });
  service.on('error', () => showError('Không khởi động được JUEE POS trên máy.'));
  service.on('exit', () => {
    if (!quitting) showError('Dịch vụ trên máy đã dừng. Hãy mở lại JUEE POS.');
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('web-contents-created', (_event, contents) => protect(contents));
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (!service?.connected) return;
    event.preventDefault();
    quitting = true;
    const timer = setTimeout(() => app.exit(), 12000);
    service.once('exit', () => { clearTimeout(timer); app.exit(); });
    service.disconnect();
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
      callback(local(details.requestingUrl) && (permission === 'fullscreen' || permission === 'clipboard-sanitized-write' ||
        (permission === 'media' && details.mediaTypes?.length > 0 && details.mediaTypes.every(type => type === 'video'))));
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'JUEE POS', submenu: [
        { label: 'Mở thư mục dữ liệu', click: () => { void shell.openPath(data); } },
        { label: 'In', accelerator: 'CmdOrCtrl+P', click: (_item, focused) => { focused?.webContents?.print(); } },
        { type: 'separator' }, { role: 'quit', label: 'Thoát JUEE POS' },
      ] },
      { role: 'editMenu', label: 'Chỉnh sửa' },
      { label: 'Xem', submenu: [{ role: 'reload', label: 'Tải lại' }, { role: 'togglefullscreen', label: 'Toàn màn hình' }] },
    ]));
    return openApp();
  }).catch(() => showError('Không mở được JUEE POS trên máy.'));
}
