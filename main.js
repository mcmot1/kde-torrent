// Main process: Electron window + WebTorrent engine + IPC API
// Features: streaming player server, tray/notifications, selective files,
// pause/resume, persistence, settings, watch folder, torrent seeding.
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Tray, Menu, Notification, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { pipeline } = require('stream');
const { execFile } = require('child_process');
const sharedFileStore = require('./shared-file-store');

app.commandLine.appendSwitch('js-flags', '--max-old-space-size=1024');

const MEDIA_EXT = ['mp4', 'mkv', 'webm', 'avi', 'mov', 'mpg', 'mpeg', 'mp3', 'flac', 'ogg', 'wav', 'm4a', 'm4b'];
const MIME = {
  mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  mov: 'video/quicktime', mpg: 'video/mpeg', mpeg: 'video/mpeg', mp3: 'audio/mpeg',
  flac: 'audio/flac', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', m4b: 'audio/mp4',
};

const ICON = path.join(__dirname, 'assets', 'icon.png');
const startedAt = Date.now();

// ---------- crash guard: log fatal errors instead of silently dying ----------
let crashLogFile = null;
const LOG_MAX_SIZE = 1024 * 1024; // ~1 МБ, дальше ротация в .1
function rotateLog(file) {
  try {
    if (fs.statSync(file).size > LOG_MAX_SIZE) fs.renameSync(file, file + '.1');
  } catch { /* файла ещё нет */ }
}
function logCrash(kind, e) {
  const line = '[' + new Date().toISOString() + '] ' + kind + ': ' + ((e && e.stack) || e) + '\n';
  try {
    if (!crashLogFile) {
      crashLogFile = path.join(app.getPath('userData'), 'crash.log');
      rotateLog(crashLogFile);
    }
    fs.appendFileSync(crashLogFile, line);
  } catch { /* userData not ready yet */ }
  try { send('log', 'Внутренняя ошибка: ' + ((e && e.message) || e)); } catch { /* ignore */ }
}
process.on('uncaughtException', (e) => logCrash('uncaughtException', e));
process.on('unhandledRejection', (e) => logCrash('unhandledRejection', e));

// ---------- single instance: второй запуск (например, двойной клик по
// .torrent-файлу) передаёт файл уже работающей копии, а не плодит второй
// клиент с общими state.json и папкой загрузки ----------
const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) app.quit();

// .torrent файлы и magnet-ссылки, переданные в командной строке (ассоциация
// файлов / протокол magnet:). Отдаём их renderer'у — тот покажет обычный
// диалог выбора папки загрузки.
const pendingOpenFiles = [];
let rendererReady = false;
function pendingItemsFromArgv(argv) {
  const items = [];
  for (const a of argv) {
    if (typeof a !== 'string') continue;
    if (a.toLowerCase().startsWith('magnet:')) items.push({ kind: 'magnet', uri: a });
    else if (a.toLowerCase().endsWith('.torrent') && fs.existsSync(a)) items.push({ kind: 'file', path: a });
  }
  return items;
}
function offerArgvItems(items, origin = 'из командной строки') {
  for (const it of items) {
    if (it.kind === 'magnet') {
      pendingOpenFiles.push({ kind: 'magnet', uri: it.uri });
      appLog('Magnet-ссылка из командной строки: ' + it.uri.slice(0, 120));
    } else {
      try {
        pendingOpenFiles.push({ kind: 'buffer', name: path.basename(it.path), buf: fs.readFileSync(it.path) });
        appLog('Торрент-файл ' + origin + ': ' + it.path);
      } catch (e) {
        appLog('Не удалось прочитать торрент-файл ' + it.path + ': ' + e.message);
      }
    }
  }
  flushPendingFiles();
}
function flushPendingFiles() {
  if (!rendererReady || !win || win.isDestroyed()) return;
  while (pendingOpenFiles.length) win.webContents.send('open-torrent-file', pendingOpenFiles.shift());
}
if (gotInstanceLock) {
  app.on('second-instance', (_e, argv) => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    offerArgvItems(pendingItemsFromArgv(argv));
  });
}

// fs-native-extensions ships a native .node binding that HARD-crashes under
// Electron's Node ABI (exit 127, not a catchable JS error). WebTorrent pulls it
// via random-access-file, which already has safe fallbacks when the module is
// absent. So we pre-seed the require cache with a pure-JS stub before
// WebTorrent is imported — locking/trim/sparse become harmless no-ops.
try {
  const fsextPath = require.resolve('fs-native-extensions');
  require.cache[fsextPath] = {
    id: fsextPath, filename: fsextPath, loaded: true,
    exports: {
      tryLock: () => true,
      waitForLock: () => Promise.resolve(),
      waitForLockSync: () => {},
      tryDowngradeLock: () => true,
      waitForDowngradeLock: () => Promise.resolve(),
      waitForDowngradeLockSync: () => {},
      tryUpgradeLock: () => true,
      waitForUpgradeLock: () => Promise.resolve(),
      waitForUpgradeLockSync: () => {},
      unlock: () => {},
      trim: () => Promise.resolve(),
      trimSync: () => {},
      sparse: () => Promise.resolve(),
      sparseSync: () => {},
      swap: () => Promise.resolve(),
      swapSync: () => {},
      getAttr: () => Promise.reject(new Error('xattr not supported')),
      getAttrSync: () => { throw new Error('xattr not supported'); },
      setAttr: () => Promise.resolve(),
      setAttrSync: () => {},
      removeAttr: () => Promise.resolve(),
      removeAttrSync: () => {},
      listAttrs: () => Promise.resolve([]),
      listAttrsSync: () => [],
    },
  };
} catch { /* fs-native-extensions not installed — nothing to stub */ }

let client = null;
let win = null;
let tray = null;
let playerWin = null;
let streamServer = null;
let streamPort = null;
let isQuitting = false;

let userDataDir = null;
let settings = {
  downloadDir: null, watchFolder: '', maxConns: 30,
  updateRepo: 'mcmot1/kde-torrent', downLimit: 0, upLimit: 0,
};
let stateFile = null;
let settingsFile = null;

let autoUpdater = null;
try { autoUpdater = require('electron-updater').autoUpdater; } catch { /* module missing */ }

// ---------- auto updates (GitHub releases provider) ----------

function updateRepo() {
  const r = (settings.updateRepo || '').trim();
  return r.includes('/') ? r : null;
}

function configureUpdater() {
  const repo = updateRepo();
  if (!autoUpdater || !app.isPackaged || !repo) return false;
  const [owner, name] = repo.split('/');
  autoUpdater.setFeedURL({ provider: 'github', owner, repo: name });
  autoUpdater.autoDownload = true;
  return true;
}

function setupUpdates() {
  if (!configureUpdater()) return;
  autoUpdater.on('update-available', (info) => {
    send('log', 'Найдено обновление v' + info.version + ', скачиваю…');
    try {
      new Notification({ title: 'KDE Torrent', body: 'Скачивается обновление до версии ' + info.version }).show();
    } catch { /* ignore */ }
  });
  autoUpdater.on('download-progress', (p) => {
    send('log', 'Скачивание обновления: ' + Math.round(p.percent) + '%');
  });
  autoUpdater.on('update-not-available', () => send('log', 'Обновлений нет — у вас последняя версия'));
  autoUpdater.on('update-downloaded', async () => {
    const r = await dialog.showMessageBox(win, {
      type: 'info', title: 'Обновление KDE Torrent',
      message: 'Обновление скачано. Перезапустить и установить сейчас?',
      buttons: ['Перезапустить', 'Позже'],
    });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on('error', (e) => send('log', 'Ошибка обновления: ' + e.message));
  setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 5000);
}

const pausedSet = new Set();           // infoHashes paused by user
const awaitingFileSelection = new Set();
const deselectedMap = new Map();       // infoHash -> Set(fileIndex)
let watchKnown = null;                 // watch folder files already seen
let watchTimer = null;
let stateTimer = null;
let FileStore;
const savedEntries = new Map();

// ---------- settings & state ----------

function loadJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function saveJSON(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch { /* ignore */ }
}
function downloadDir() {
  return settings.downloadDir || path.join(os.homedir(), 'Downloads', 'kde_torrent');
}
function connectionLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 30;
  return Math.max(10, Math.min(40, Math.round(parsed)));
}
function deselected(hash) {
  if (!deselectedMap.has(hash)) deselectedMap.set(hash, new Set());
  return deselectedMap.get(hash);
}
function magnetKey(magnet) {
  return /[?&]xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(magnet)?.[1].toLowerCase() || magnet;
}

function saveState() {
  if (!client || !stateFile) return;
  for (const t of client.torrents) {
    if (!t.magnetURI || t.seedingPending) continue;
    const key = magnetKey(t.magnetURI);
    const entry = {
      ...savedEntries.get(key),
      magnet: t.magnetURI,
      path: t.path,
      paused: pausedSet.has(t.infoHash),
      awaitingFileSelection: awaitingFileSelection.has(t.infoHash),
      files: [...(deselectedMap.get(t.infoHash) || [])].sort((a, b) => a - b),
    };
    if (t.torrentFile) entry.metadata = Buffer.from(t.torrentFile).toString('base64');
    if (t.ready && t.resumeStore && !t.resumeStore.pendingWrites && t.bitfield) {
      try {
        const files = t.resumeStore.checkpoint();
        if (files) entry.checkpoint = { bitfield: Buffer.from(t.bitfield.buffer).toString('base64'), files };
        else delete entry.checkpoint;
      } catch (error) {
        delete entry.checkpoint;
        appLog('Не удалось сохранить проверенные блоки: ' + error.message);
      }
    }
    savedEntries.set(key, entry);
  }
  const entries = [...savedEntries.values()];
  try {
    const temp = stateFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ magnets: entries.map((e) => e.magnet), entries }, null, 2));
    fs.renameSync(temp, stateFile);
  } catch (error) { appLog('Ошибка сохранения торрентов: ' + error.message); }
}

// ---------- webtorrent ----------

async function getClient() {
  if (client) return client;
  const [mod, storeModule] = await Promise.all([import('webtorrent'), import('fs-chunk-store')]);
  if (client) return client;
  FileStore = sharedFileStore(storeModule.default);
  const WebTorrent = mod.default || mod;
  client = new WebTorrent({
    maxConns: connectionLimit(settings.maxConns),
    storeCacheSlots: 0,
    downloadLimit: (settings.downLimit || 0) > 0 ? settings.downLimit * 1024 : -1,
    uploadLimit: (settings.upLimit || 0) > 0 ? settings.upLimit * 1024 : -1,
  });
  client.on('error', (e) => send('log', 'Ошибка клиента: ' + e.message));
  startStreamServer();
  return client;
}

function send(channel, data) {
  if (channel === 'log') appLog(String(data));
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

// persistent diagnostics: every log message also goes to app.log in userData
let appLogFile = null;
function appLog(msg) {
  try {
    if (!appLogFile) {
      appLogFile = path.join(app.getPath('userData'), 'app.log');
      rotateLog(appLogFile);
    }
    fs.appendFileSync(appLogFile, '[' + new Date().toISOString() + '] ' + msg + '\n');
  } catch { /* ignore */ }
}
appLog('MAIN START');

function serialize(t) {
  const des = deselectedMap.get(t.infoHash) || new Set();
  const selectedFiles = t.files.filter((_file, index) => !des.has(index));
  return {
    infoHash: t.infoHash,
    name: t.name || 'Получение метаданных…',
    magnetURI: t.magnetURI,
    length: t.length || 0,
    downloaded: t.downloaded,
    uploaded: t.uploaded,
    progress: t.progress,
    checking: !!t.metadata && !t.ready,
    checkProgress: t.metadata && !t.ready && !t._hasStartupBitfield && t.pieces.length
      ? Math.min(1, (t.resumeStore?.checkedPieces.size || 0) / t.pieces.length) : null,
    downloadSpeed: t.downloadSpeed,
    uploadSpeed: t.uploadSpeed,
    numPeers: t.numPeers,
    paused: pausedSet.has(t.infoHash),
    awaitingFileSelection: awaitingFileSelection.has(t.infoHash),
    done: t.done,
    selectedDone: !t.done && selectedFiles.length > 0 && selectedFiles.every((f) => f.done),
    eta: (!des.size && !t.done && !pausedSet.has(t.infoHash) && t.downloadSpeed > 0 && isFinite(t.timeRemaining))
      ? t.timeRemaining : Infinity,
    files: (t.files || []).map((f, i) => ({
      index: i, name: f.name, length: f.length, path: f.path,
      selected: !des.has(i),
      playable: MEDIA_EXT.includes((f.name.split('.').pop() || '').toLowerCase()),
    })),
  };
}
function listTorrents() { return client ? client.torrents.map(serialize) : []; }

// peers of one torrent (by infoHash) or of all torrents (hash = null)
function listPeers(hash) {
  const out = [];
  for (const t of (client ? client.torrents : [])) {
    if (hash && t.infoHash !== hash) continue;
    for (const w of t.wires || []) {
      out.push({
        address: w.remoteAddress
          ? w.remoteAddress + (w.remotePort ? ':' + w.remotePort : '')
          : (w.peerId ? String(w.peerId).slice(0, 12) + '…' : '—'),
        down: typeof w.downloadSpeed === 'function' ? w.downloadSpeed() : 0,
        up: typeof w.uploadSpeed === 'function' ? w.uploadSpeed() : 0,
      });
    }
  }
  out.sort((a, b) => b.down - a.down);
  return out;
}

async function addTorrent(source, { timeoutMs = 15000, path: customPath, paused, deselected: desel, chooseFiles = false, resumeEntry } = {}) {
  const c = await getClient();
  // WebTorrent accepts magnet URIs / infoHashes / Buffer, but NOT file paths.
  // Convert a .torrent file path into its raw bytes.
  let input = source;
  if (typeof source === 'string' && !/^magnet:/i.test(source)) {
    try {
      input = fs.readFileSync(source);
    } catch {
      return { ok: false, error: 'Не удалось прочитать файл: ' + source };
    }
  }
  const dlPath = customPath || downloadDir();
  try { fs.mkdirSync(dlPath, { recursive: true }); } catch (e) {
    return { ok: false, error: 'Не удалось создать папку загрузки: ' + e.message };
  }
  // infoHash из источника: у WebTorrent он появляется у объекта торрента
  // только после асинхронного парсинга, а восстановленное состояние
  // (пауза/выбор файлов) нужно засеять ДО события metadata
  let srcHash = null;
  let bitfield;
  try {
    const pt = await import('parse-torrent');
    const parse = pt.default || pt;
    let parsed = await parse(input);
    if (parsed && parsed.infoHash) srcHash = parsed.infoHash.toLowerCase();
    if (resumeEntry?.metadata) {
      try {
        const cached = Buffer.from(resumeEntry.metadata, 'base64');
        const metadata = await parse(cached);
        if (metadata.infoHash === srcHash) {
          input = cached;
          parsed = metadata;
        }
      } catch (error) { appLog('Кэш метаданных недоступен: ' + error.message); }
    }
    if (resumeEntry?.checkpoint && parsed.pieces && parsed.files) {
      const store = new FileStore(parsed.pieceLength, { path: dlPath, files: parsed.files, length: parsed.length });
      const saved = resumeEntry.checkpoint;
      const bits = Buffer.from(saved.bitfield, 'base64');
      if (bits.length === Math.ceil(parsed.pieces.length / 8) &&
          JSON.stringify(store.snapshot()) === JSON.stringify(saved.files)) {
        bitfield = bits;
      }
    }
  } catch (e) { /* некорректный ввод — addTorrent вернёт ошибку ниже */ }
  // NOTE: client.get() is ASYNC in WebTorrent 3.x — without await it returns a
  // Promise (always truthy), which used to make every add a false "duplicate".
  let existing = null;
  try { existing = await c.get(input); } catch { /* not found */ }
  if (existing) return { ok: true, infoHash: existing.infoHash, dup: true, torrent: serialize(existing) };
  return new Promise((resolve) => {
    let done = false;
    let waitingForSelection = false;
    const finish = (res) => { if (!done) { done = true; resolve(res); } };
    let t;
    try {
      t = c.add(input, {
        path: dlPath,
        deselect: true,
        store: FileStore,
        storeCacheSlots: 0,
        maxWebConns: 2,
        bitfield,
      });
    } catch (e) { return finish({ ok: false, error: e.message }); }
    // восстановленное состояние (пауза/выбор файлов) применится в applySelections на metadata
    const seedHash = srcHash || t.infoHash;
    if (seedHash && paused) pausedSet.add(seedHash);
    if (seedHash && Array.isArray(desel)) deselectedMap.set(seedHash, new Set(desel.map(Number)));
    t.on('metadata', () => {
      if (Array.isArray(t.so) && !deselectedMap.has(t.infoHash)) {
        const included = new Set(t.so);
        deselectedMap.set(t.infoHash, new Set(t.files.map((_f, i) => i).filter((i) => !included.has(i))));
      }
      applySelections(t);
      send('torrents', listTorrents());
      saveState();
      if (chooseFiles) {
        clearTimeout(timer);
        finish({ ok: true, infoHash: t.infoHash, torrent: serialize(t) });
      }
    });
    t.once('infoHash', () => {
      if (!chooseFiles) return;
      awaitingFileSelection.add(t.infoHash);
      pausedSet.add(t.infoHash);
      waitingForSelection = true;
      saveState();
    });
    t.on('done', () => {
      send('torrents', listTorrents());
      saveState();
      if (Date.now() - startedAt > 60000) {
        try { new Notification({ title: 'Загрузка завершена', body: t.name }).show(); } catch { /* ignore */ }
      }
    });
    t.on('error', (e) => {
      if (waitingForSelection && awaitingFileSelection.has(t.infoHash)) {
        awaitingFileSelection.delete(t.infoHash);
        pausedSet.delete(t.infoHash);
        deselectedMap.delete(t.infoHash);
        saveState();
      }
      send('log', 'Ошибка торрента: ' + e.message);
      finish({ ok: false, error: e.message });
    });
    t.on('ready', () => {
      t.resumeStore?.checkedPieces.clear();
      saveState();
      finish({ ok: true, infoHash: t.infoHash });
    });
    const timer = setTimeout(() => finish({ ok: false, infoHash: t.infoHash, error: 'Таймаут ожидания торрента' }), timeoutMs);
    timer.unref();
    t.once('ready', () => clearTimeout(timer));
    t.once('close', () => {
      clearTimeout(timer);
      finish({ ok: false, error: 'Торрент закрыт' });
    });
  });
}

// Re-apply paused / deselected state when metadata becomes available
function applySelections(t) {
  if (!t.pieces?.length) return;
  const des = deselected(t.infoHash);
  // Соседние файлы могут делить один кусок. Перестраиваем общий набор
  // кусков, сохраняя независимые запросы встроенного плеера.
  t.deselect(0, t.pieces.length - 1);
  if (pausedSet.has(t.infoHash)) return;
  if (!des.size) t.select(0, t.pieces.length - 1);
  else t.files.forEach((f, i) => { if (!des.has(i)) f.select(); });
}

async function setPaused(hash, paused) {
  const t = client && (await client.get(hash));
  if (!t || awaitingFileSelection.has(hash)) return listTorrents();
  if (paused) pausedSet.add(hash); else pausedSet.delete(hash);
  if (t) applySelections(t);
  saveState(); // пауза должна переживать перезапуск
  return listTorrents();
}

// Force recheck (как в qBittorrent): удаляем торрент БЕЗ данных и добавляем
// заново — при добавлении WebTorrent пересчитывает хеши существующих кусков
// на диске (событие 'ready' приходит после верификации), прогресс
// корректируется, недостающие куски докачиваются. Пауза и выбор файлов
// сохраняются: pausedSet/deselectedMap не трогаем, applySelections их
// применит заново на 'metadata'.
async function recheckTorrent(hash) {
  const c = await getClient();
  const t = await c.get(hash); // client.get() асинхронный — не забывать await
  if (!t) return { ok: false, error: 'Торрент не найден' };
  const source = t.torrentFile || t.magnetURI;
  const name = t.name || t.magnetURI;
  const savePath = t.path; // сохраняем исходную папку загрузки
  await new Promise((r) => c.remove(hash, { destroyStore: false }, r));
  send('torrents', listTorrents());
  const res = await addTorrent(source, { timeoutMs: 30 * 60 * 1000, path: savePath }); // большие раздачи проверяются долго
  if (res.ok) send('log', 'Проверка торрента завершена: ' + name);
  return res;
}

// ---------- streaming server for the built-in player ----------

function startStreamServer() {
  if (streamServer) return;
  streamServer = http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end();
    }
    const m = req.url.match(/^\/stream\/([a-f0-9]{40})\/(\d+)$/i);
    if (!m) { res.statusCode = 404; return res.end(); }
    const t = client && (await client.get(m[1]));
    const f = t && t.files && t.files[Number(m[2])];
    if (!f || awaitingFileSelection.has(t.infoHash)) { res.statusCode = 404; return res.end(); }
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    let start = 0, end = f.length - 1, status = 200;
    const range = req.method === 'GET' && req.headers.range?.match(/^bytes=(\d*)-(\d*)$/i);
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), end);
      } else {
        start = Math.max(0, f.length - Number(range[2]));
      }
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${f.length}`, 'Accept-Ranges': 'bytes' });
        return res.end();
      }
      status = 206;
    }
    res.writeHead(status, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${f.length}` } : {}),
    });
    if (req.method === 'HEAD' || f.length === 0) return res.end();
    pipeline(f.createReadStream({ start, end }), res, (error) => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') appLog('Ошибка потока: ' + error.message);
    });
  });
  streamServer.listen(0, '127.0.0.1', () => { streamPort = streamServer.address().port; });
}

async function openPlayer(hash, index) {
  const t = client && (await client.get(hash));
  const f = t && t.files && t.files[index];
  if (!f) return { ok: false, error: 'Файл не найден' };
  if (awaitingFileSelection.has(hash)) return { ok: false, error: 'Сначала подтвердите выбор файлов' };
  if (playerWin && !playerWin.isDestroyed()) playerWin.close();
  playerWin = new BrowserWindow({
    width: 960, height: 640, backgroundColor: '#000', title: f.name,
    icon: nativeImage.createFromPath(ICON),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  const q = new URLSearchParams({ hash, index: String(index), name: f.name });
  playerWin.loadFile(path.join(__dirname, 'renderer', 'player.html'), { search: q.toString() });
  return { ok: true };
}

// ---------- tray / window ----------

function aggregateProgress() {
  if (!client || !client.torrents.length) return -1;
  const active = client.torrents.filter((t) => !t.done && !pausedSet.has(t.infoHash) && t.progress > 0);
  if (!active.length) return -1;
  return active.reduce((s, t) => s + t.progress, 0) / active.length;
}

function createTray() {
  const icon = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('KDE Torrent');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Показать', click: () => win && win.show() },
    { label: 'Выход', click: () => { isQuitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { if (win) win.isVisible() ? win.hide() : win.show(); });
}

function createWindow() {
  // restore previous window position and size
  let ws = null;
  try { ws = JSON.parse(fs.readFileSync(path.join(userDataDir, 'window-state.json'), 'utf8')); } catch { /* first run */ }
  win = new BrowserWindow({
    width: (ws && ws.width) || 1100,
    height: (ws && ws.height) || 720,
    x: ws && Number.isInteger(ws.x) ? ws.x : undefined,
    y: ws && Number.isInteger(ws.y) ? ws.y : undefined,
    minWidth: 900, minHeight: 600,
    backgroundColor: '#12141a', title: 'KDE Torrent',
    autoHideMenuBar: true, // hide the default English menu (shows on Alt if needed)
    icon: nativeImage.createFromPath(ICON),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => { rendererReady = true; flushPendingFiles(); });
  // persist window bounds (debounced)
  let saveTimer = null;
  const saveBounds = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        fs.writeFileSync(path.join(userDataDir, 'window-state.json'), JSON.stringify(win.getBounds()));
      } catch { /* ignore */ }
    }, 500);
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('close', (e) => {
    if (!isQuitting) { e.preventDefault(); win.hide(); } // close -> tray
  });
  if (process.argv.includes('--selftest')) {
    win.webContents.on('did-finish-load', () => {
      try {
        fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.log'), 'SELFTEST_OK ' + new Date().toISOString());
        // ждём первый опрос stats (1 с), чтобы на снимке были реальные данные
        setTimeout(() => {
          win.webContents.capturePage().then((img) => {
            try { fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.png'), img.toPNG()); } catch { /* ignore */ }
            setTimeout(() => { isQuitting = true; app.quit(); }, 1500);
          });
        }, 2500);
      } catch { /* ignore */ }
    });
  }
}

// ---------- watch folder ----------

function rescanWatchFolder() {
  if (!settings.watchFolder) return;
  let files;
  try {
    files = fs.readdirSync(settings.watchFolder).filter((n) => n.toLowerCase().endsWith('.torrent'));
  } catch { return; }
  const full = files.map((n) => path.join(settings.watchFolder, n));
  const fresh = watchKnown ? full.filter((p) => !watchKnown.has(p)) : [];
  watchKnown = new Set(full);
  if (!fresh.length) return;
  offerArgvItems(fresh.map((p) => ({ kind: 'file', path: p })), 'из папки наблюдения');
  if (win && !win.isDestroyed() && !win.isVisible()) {
    try {
      const notice = new Notification({ title: 'Новые торренты', body: 'Откройте KDE Torrent и выберите файлы для загрузки.' });
      notice.on('click', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
      notice.show();
    } catch { /* уведомления могут быть недоступны */ }
  }
}

// ---------- .torrent file association (per-user HKCU, без прав админа) ----------
// Установщик пишет регистрацию в HKLM; переключатель в настройках управляет
// per-user переопределением в HKCU\Software\Classes (оно важнее HKLM) и
// сбрасывает UserChoice — выбор пользователя в Windows важнее любой
// регистрации, без его сброса двойной клик может открывать другую программу.
const ASSOC_PROGID = 'Torrent File';
const USERCHOICE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.torrent\\UserChoice';

function reg(args) {
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: String(stdout || '') }));
  });
}
function regDefaultValue(out) {
  const m = out.match(/REG_SZ\s+(.*)/);
  return m ? m[1].trim() : '';
}
// эффективное состояние: если задан UserChoice — решает он, иначе HKCR
async function getFileAssoc() {
  try {
    let torrentOn = false;
    const uc = await reg(['query', USERCHOICE_KEY, '/v', 'ProgId']);
    if (uc.ok) {
      const m = uc.out.match(/ProgId\s+REG_SZ\s+(.+)/);
      torrentOn = !!m && m[1].trim().toLowerCase() === ASSOC_PROGID.toLowerCase();
    } else {
      const q = await reg(['query', 'HKCR\\.torrent', '/ve']);
      const progid = q.ok ? regDefaultValue(q.out) : '';
      if (progid) {
        const c = await reg(['query', `HKCR\\${progid}\\shell\\open\\command`, '/ve']);
        torrentOn = c.ok && c.out.toLowerCase().includes(path.basename(process.execPath).toLowerCase());
      }
    }
    const mg = await reg(['query', 'HKCR\\magnet\\shell\\open\\command', '/ve']);
    const magnetOn = mg.ok && mg.out.toLowerCase().includes(path.basename(process.execPath).toLowerCase());
    return torrentOn && magnetOn;
  } catch { return false; }
}
async function setFileAssoc(enable) {
  const exe = process.execPath;
  const cmd = app.isPackaged ? `"${exe}" "%1"` : `"${exe}" "${app.getAppPath()}" "%1"`;
  if (enable) {
    await reg(['add', 'HKCU\\Software\\Classes\\.torrent', '/ve', '/d', ASSOC_PROGID, '/f']);
    await reg(['add', `HKCU\\Software\\Classes\\${ASSOC_PROGID}`, '/ve', '/d', 'Торрент-файл', '/f']);
    await reg(['add', `HKCU\\Software\\Classes\\${ASSOC_PROGID}\\DefaultIcon`, '/ve', '/d', `"${exe}",0`, '/f']);
    await reg(['add', `HKCU\\Software\\Classes\\${ASSOC_PROGID}\\shell\\open`, '/ve', '/d', 'Open with KDE Torrent', '/f']);
    await reg(['add', `HKCU\\Software\\Classes\\${ASSOC_PROGID}\\shell\\open\\command`, '/ve', '/d', cmd, '/f']);
    // протокол magnet: — та же per-user регистрация
    await reg(['add', 'HKCU\\Software\\Classes\\magnet', '/ve', '/d', 'URL:Magnet URI', '/f']);
    await reg(['add', 'HKCU\\Software\\Classes\\magnet', '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f']);
    await reg(['add', 'HKCU\\Software\\Classes\\magnet\\shell\\open\\command', '/ve', '/d', cmd, '/f']);
    // UserChoice (запомненный выбор пользователя) важнее регистрации;
    // на новых Windows ключ защищён ACL — тогда предлагаем системный диалог
    await reg(['delete', USERCHOICE_KEY, '/f']);
  } else {
    await reg(['delete', 'HKCU\\Software\\Classes\\.torrent', '/f']);
    await reg(['delete', `HKCU\\Software\\Classes\\${ASSOC_PROGID}`, '/f']);
    // magnet трогаем, только если он указывает на нас
    const mg = await reg(['query', 'HKCR\\magnet\\shell\\open\\command', '/ve']);
    if (mg.ok && mg.out.toLowerCase().includes(path.basename(process.execPath).toLowerCase())) {
      await reg(['delete', 'HKCU\\Software\\Classes\\magnet', '/f']);
    }
    const uc = await reg(['query', USERCHOICE_KEY, '/v', 'ProgId']);
    if (uc.ok && uc.out.toLowerCase().includes(ASSOC_PROGID.toLowerCase())) {
      await reg(['delete', USERCHOICE_KEY, '/f']);
    }
    // HKLM-регистрацию установщика без прав админа не удалить — маскируем
    // пустым значением в HKCU (per-user переопределение важнее HKLM)
    if (await getFileAssoc()) {
      await reg(['delete', 'HKLM\\SOFTWARE\\Classes\\.torrent', '/f']);
      await reg(['delete', `HKLM\\SOFTWARE\\Classes\\${ASSOC_PROGID}`, '/f']);
      if (await getFileAssoc()) {
        await reg(['add', 'HKCU\\Software\\Classes\\.torrent', '/ve', '/d', '', '/f']);
      }
    }
  }
  const state = await getFileAssoc();
  const blocked = enable && !state; // регистрация есть, но UserChoice держит чужую программу
  appLog('Ассоциация .torrent: ' + (state ? 'включена' : blocked ? 'зарегистрирована, но перекрыта выбором Windows' : 'выключена'));
  if (blocked) offerOpenWithDialog();
  return { state, blocked };
}

// Системный диалог «Открыть с помощью» — единственный поддерживаемый Windows
// способ сменить UserChoice без прав админа: пользователь сам выбирает
// KDE Torrent и «Всегда», Windows записывает выбор с валидным хешем.
let openWithOffered = false;
async function offerOpenWithDialog() {
  if (openWithOffered || !win || win.isDestroyed()) return;
  openWithOffered = true;
  try {
    const r = await dialog.showMessageBox(win, {
      type: 'info', title: 'Ассоциация .torrent',
      message: 'Файлы .torrent сейчас открывает другая программа',
      detail: 'Регистрация KDE Torrent добавлена, но Windows запомнила другой выбор. ' +
        'В системном диалоге выберите KDE Torrent и нажмите «Всегда». ' +
        'Для magnet-ссылок выбор делается в браузере при первом клике по ссылке.',
      buttons: ['Открыть диалог выбора', 'Позже'],
    });
    if (r.response === 0) {
      // диалогу нужен реальный файл с расширением .torrent
      const sample = path.join(os.tmpdir(), 'kde-torrent-assoc.torrent');
      try { if (!fs.existsSync(sample)) fs.writeFileSync(sample, ''); } catch { /* ignore */ }
      execFile('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', sample], { windowsHide: true }, () => {});
    }
  } catch { /* ignore */ }
  openWithOffered = false;
}

// ---------- IPC & startup ----------

app.whenReady().then(async () => {
  if (!gotInstanceLock) return; // вторая копия — уже выходит
  appLog('READY');
  userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  stateFile = path.join(userDataDir, 'state.json');
  settingsFile = path.join(userDataDir, 'settings.json');
  settings = { ...settings, ...loadJSON(settingsFile, {}) };
  settings.maxConns = connectionLimit(settings.maxConns);
  fs.mkdirSync(downloadDir(), { recursive: true });

  ipcMain.handle('add-magnet', (_e, { uri, path: dlPath }) => addTorrent(uri, { path: dlPath, chooseFiles: true }));
  ipcMain.handle('add-buffer', (_e, { buf, path: dlPath }) => addTorrent(Buffer.from(buf), { path: dlPath, chooseFiles: true }));
  ipcMain.handle('pick-torrent-file', async () => {
    const res = await dialog.showOpenDialog(win, {
      filters: [{ name: 'Torrent files', extensions: ['torrent'] }], properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, error: 'cancelled' };
    try {
      const p = res.filePaths[0];
      return { ok: true, name: path.basename(p), buf: fs.readFileSync(p) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('pause', (_e, hash) => setPaused(hash, true));
  ipcMain.handle('resume', (_e, hash) => setPaused(hash, false));
  ipcMain.handle('remove', async (_e, { hash, deleteFiles }) => {
    const c = await getClient();
    const t = await c.get(hash); // client.get() асинхронный
    if (t) {
      await new Promise((r) => {
        c.remove(hash, { destroyStore: !!deleteFiles }, () => r());
        setTimeout(r, 5000); // страховка, если callback не придёт
      });
      appLog('Торрент удалён' + (deleteFiles ? ' вместе с файлами' : '') + ': ' + (t.name || hash));
    }
    pausedSet.delete(hash); deselectedMap.delete(hash); awaitingFileSelection.delete(hash);
    savedEntries.delete(hash);
    saveState();
    return listTorrents();
  });
  ipcMain.handle('recheck', (_e, hash) => recheckTorrent(hash));
  ipcMain.handle('peers', (_e, hash) => {
    try {
      return listPeers(hash);
    } catch (e) {
      appLog('peers error: ' + ((e && e.stack) || e));
      return [];
    }
  });
  ipcMain.handle('set-file', async (_e, { hash, index, selected }) => {
    const t = client && (await client.get(hash));
    if (t && Number.isInteger(index) && index >= 0 && index < t.files.length) {
      const des = deselected(hash);
      if (selected) des.delete(index);
      else des.add(index);
      applySelections(t);
      saveState(); // выбор файлов должен переживать перезапуск
    }
    return listTorrents();
  });
  ipcMain.handle('set-files', async (_e, { hash, selected }) => {
    const t = client && (await client.get(hash));
    if (!t || !t.files.length) return { ok: false, error: 'Список файлов недоступен' };
    if (!Array.isArray(selected) || selected.some((i) => !Number.isInteger(i) || i < 0 || i >= t.files.length)) {
      return { ok: false, error: 'Некорректный выбор файлов' };
    }
    const included = new Set(selected);
    if (awaitingFileSelection.has(hash) && !included.size) {
      return { ok: false, error: 'Выберите хотя бы один файл' };
    }
    deselectedMap.set(hash, new Set(t.files.map((_f, i) => i).filter((i) => !included.has(i))));
    if (awaitingFileSelection.delete(hash)) pausedSet.delete(hash);
    applySelections(t);
    saveState();
    return { ok: true, torrents: listTorrents() };
  });
  ipcMain.handle('log-msg', (_e, msg) => appLog('[UI] ' + String(msg)));
  ipcMain.handle('stats', () => {
    try {
      if (win && !win.isDestroyed()) win.setProgressBar(aggregateProgress());
      const g = client
        ? { downSpeed: client.downloadSpeed, upSpeed: client.uploadSpeed }
        : { downSpeed: 0, upSpeed: 0 };
      return { torrents: listTorrents(), global: g };
    } catch (e) {
      appLog('stats error: ' + ((e && e.stack) || e));
      return { torrents: [], global: { downSpeed: 0, upSpeed: 0 } };
    }
  });
  ipcMain.handle('play', (_e, { hash, index }) => openPlayer(hash, index));
  ipcMain.handle('stream-url', (_e, { hash, index }) => {
    if (!streamPort) return null;
    return `http://127.0.0.1:${streamPort}/stream/${hash}/${index}`;
  });
  ipcMain.handle('open-folder', () => shell.openPath(downloadDir()));
  ipcMain.handle('copy', (_e, text) => clipboard.writeText(text));
  ipcMain.handle('open-url', (_e, url) => shell.openExternal(url));
  ipcMain.handle('seed', async (_e, kind) => {
    const c = await getClient();
    let input;
    if (kind === 'folder') {
      const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (res.canceled || !res.filePaths[0]) return { ok: false, error: 'cancelled' };
      const root = res.filePaths[0];
      const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
        d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
      input = walk(root);
      if (!input.length) return { ok: false, error: 'Папка пуста' };
    } else {
      const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
      if (res.canceled || !res.filePaths.length) return { ok: false, error: 'cancelled' };
      input = res.filePaths.length === 1 ? res.filePaths[0] : res.filePaths;
    }
    return new Promise((resolve) => {
      const seeding = c.seed(input, { store: FileStore }, (t) => {
        t.seedingPending = false;
        pausedSet.add(t.infoHash); // seeds don't "download"
        saveState();
        resolve({ ok: true, magnetURI: t.magnetURI, name: t.name });
      });
      seeding.seedingPending = true;
    });
  });
  ipcMain.handle('settings-get', () => ({ ...settings, downloadDir: downloadDir() }));
  ipcMain.handle('settings-set', (_e, patch) => {
    if (patch.watchFolder !== undefined && patch.watchFolder !== settings.watchFolder) watchKnown = null;
    settings = { ...settings, ...patch };
    saveJSON(settingsFile, settings);
    if (settings.downloadDir) fs.mkdirSync(downloadDir(), { recursive: true });
    if (client) {
      // WebTorrent 3.x: throttleDownload/throttleUpload (setDownloadLimit не существует)
      client.throttleDownload((settings.downLimit || 0) > 0 ? settings.downLimit * 1024 : -1);
      client.throttleUpload((settings.upLimit || 0) > 0 ? settings.upLimit * 1024 : -1);
    }
    return { ...settings, downloadDir: downloadDir() };
  });
  ipcMain.handle('browse-dir', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('file-assoc-get', () => getFileAssoc());
  ipcMain.handle('file-assoc-set', (_e, enable) => setFileAssoc(!!enable));
  ipcMain.handle('open-torrent-folder', async (_e, hash) => {
    const t = client && (await client.get(hash));
    if (!t || !t.path) return { ok: false, error: 'Торрент не найден' };
    const err = await shell.openPath(t.path);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('pause-all', async () => {
    const c = await getClient();
    for (const t of c.torrents) await setPaused(t.infoHash, true);
    saveState();
    return listTorrents();
  });
  ipcMain.handle('resume-all', async () => {
    const c = await getClient();
    for (const t of c.torrents) await setPaused(t.infoHash, false);
    saveState();
    return listTorrents();
  });
  ipcMain.handle('about', () => {
    let changelog = '';
    try { changelog = fs.readFileSync(path.join(__dirname, 'CHANGELOG.md'), 'utf8'); } catch { /* ignore */ }
    return { version: require('./package.json').version, changelog };
  });
  ipcMain.handle('check-updates', async () => {
    if (!autoUpdater) return { ok: false, error: 'Модуль обновлений недоступен' };
    if (!app.isPackaged) return { ok: false, error: 'Проверка обновлений работает только в установленной версии' };
    if (!updateRepo()) return { ok: false, error: 'Укажите репозиторий обновлений в настройках (owner/repo на GitHub)' };
    try {
      configureUpdater();
      const res = await autoUpdater.checkForUpdates();
      if (res && res.updateInfo && res.updateInfo.version !== require('./package.json').version) {
        return { ok: true, version: res.updateInfo.version };
      }
      return { ok: true, version: null };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  createWindow();
  appLog('WINDOW OK');
  offerArgvItems(pendingItemsFromArgv(process.argv)); // запуск с .torrent/magnet
  createTray();
  appLog('TRAY OK');
  setupUpdates();
  appLog('UPDATES OK');

  // restore torrents from previous session (entries — с папками, паузой и
  // снятыми галочками файлов)
  const saved = loadJSON(stateFile, { magnets: [] });
  const entries = Array.isArray(saved.entries) && saved.entries.length
    ? saved.entries
    : (saved.magnets || []).map((m) => ({ magnet: m }));
  for (const e of entries) if (e.magnet) savedEntries.set(magnetKey(e.magnet), e);
  for (const e of entries) {
    if (e.magnet) addTorrent(e.magnet, { path: e.path, paused: e.paused, deselected: e.files, chooseFiles: e.awaitingFileSelection === true, resumeEntry: e }).catch(() => {});
  }
  stateTimer = setInterval(saveState, 30000);
  setInterval(() => {
    const memory = process.memoryUsage();
    appLog('MEM rss=' + Math.round(memory.rss / 1048576) + 'MB heap=' +
      Math.round(memory.heapUsed / 1048576) + 'MB torrents=' + (client ? client.torrents.length : 0));
  }, 60000).unref();

  // watch folder scan
  watchTimer = setInterval(rescanWatchFolder, 15000);

  // diagnostics: env KDE_ADDTEST=1 (or --addtest) adds torrents from F:\Фильмы\torrent and logs to addtest.log
  if (process.env.KDE_ADDTEST === '1' || process.argv.includes('--addtest')) {
    const logFile = path.join(userDataDir, 'addtest.log');
    const alog = (s) => { try { fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] ' + s + '\n'); } catch { /* ignore */ } };
    alog('ADDTEST START');
    (async () => {
      try {
        const dir = 'F:\\Фильмы\\torrent';
        const files = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.torrent'));
        alog('files found: ' + files.length);
        alog('adding via addTorrent: ' + files[0]);
        const res = await addTorrent(path.join(dir, files[0]));
        alog('addTorrent result: ' + JSON.stringify(res));
        setInterval(() => {
          try {
            alog('TICK client.torrents=' + (client ? client.torrents.length : -1) +
              ' listTorrents=' + listTorrents().length +
              ' stats=' + JSON.stringify({ torrents: listTorrents().length }));
          } catch (e) { alog('TICK ERROR: ' + ((e && e.stack) || e)); }
        }, 5000);
        // exercise peers + recheck paths (пиры успевают подключиться за ~15 с)
        setTimeout(async () => {
          try {
            const peers = listPeers(null);
            alog('PEERS count=' + peers.length + ' sample=' + JSON.stringify(peers.slice(0, 3)));
            const hash = client && client.torrents[0] && client.torrents[0].infoHash;
            if (hash) {
              alog('RECHECK start ' + hash);
              const res = await recheckTorrent(hash);
              alog('RECHECK result: ' + JSON.stringify(res));
              alog('PEERS after recheck: ' + listPeers(hash).length);
            }
          } catch (e) { alog('RECHECK ERROR: ' + ((e && e.stack) || e)); }
        }, 15000);
      } catch (e) { alog('ADDTEST ERROR: ' + ((e && e.stack) || e)); }
    })();
    setInterval(() => alog('ALIVE ' + Math.round(process.uptime()) + 's'), 5000);
    setTimeout(() => { alog('ADDTEST END'); isQuitting = true; app.quit(); }, 60000);
  }

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => {
  if (!isQuitting || client) saveState();
  isQuitting = true;
  if (stateTimer) clearInterval(stateTimer);
});
app.on('window-all-closed', async () => {
  if (isQuitting) {
    if (watchTimer) clearInterval(watchTimer);
    if (streamServer) streamServer.close();
    if (client) await new Promise((r) => client.destroy(r));
    app.quit();
  }
});
