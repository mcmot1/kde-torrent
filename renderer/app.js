const $ = (s) => document.querySelector(s);
const list = $('#torrentList');
const empty = $('#empty');

// ---------- persistent UI state ----------
const ui = Object.assign(
  { sortKey: 'name', sortDir: 1, filter: 'all', search: '', peersOpen: false },
  JSON.parse(localStorage.getItem('ui') || '{}')
);
function saveUi() { localStorage.setItem('ui', JSON.stringify(ui)); }

const expanded = new Set();   // infoHashes with open file list
let lastData = { torrents: [], global: { downSpeed: 0, upSpeed: 0 } };

// ---------- helpers ----------
function fmtBytes(n) {
  if (!n && n !== 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i > 0 ? 1 : 0) + ' ' + u[i];
}
function fmtSpeed(n) { return fmtBytes(n) + '/s'; }
function fmtEta(ms) {
  if (!isFinite(ms) || ms <= 0) return '—';
  const s = Math.ceil(ms / 1000);
  if (s >= 359999) return '∞';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? h + ':' + p(m) + ':' + p(sec) : m + ':' + p(sec);
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function statusOf(t) {
  if (t.checking) return ['Проверка файлов', '', 1];
  if (t.done) return ['Скачан', 'status-done', 3];
  if (t.awaitingFileSelection) return ['Выбор файлов', 'status-paused', 2];
  if (t.paused) return ['Пауза', 'status-paused', 2];
  if (t.selectedDone) return ['Выбранное скачано', 'status-done', 3];
  if (t.downloadSpeed > 0) return ['Скачивается', '', 0];
  return ['Ожидание', '', 1];
}

// ---------- filtering & sorting ----------
function visibleTorrents(torrents) {
  let ts = torrents.filter((t) => {
    if (ui.search && !t.name.toLowerCase().includes(ui.search.toLowerCase())) return false;
    if (ui.filter === 'active') return !t.done && !t.selectedDone && !t.paused;
    if (ui.filter === 'paused') return t.paused;
    if (ui.filter === 'done') return t.done || (t.selectedDone && !t.paused);
    return true;
  });
  const k = ui.sortKey;
  ts.sort((a, b) => {
    const va = k === 'status' ? statusOf(a)[2] : a[k];
    const vb = k === 'status' ? statusOf(b)[2] : b[k];
    if (va == null) return 1;
    if (vb == null) return -1;
    return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * ui.sortDir;
  });
  return ts;
}

// ---------- rendering ----------
function render(data) {
  lastData = data;
  const torrents = visibleTorrents(data.torrents);
  empty.style.display = data.torrents.length ? 'none' : 'block';

  document.querySelectorAll('#thead th').forEach((th) => {
    const k = th.dataset.k;
    th.className = k === ui.sortKey ? 'sorted' : '';
    th.textContent = th.textContent.replace(/ [▲▼]$/, '') + (k === ui.sortKey ? (ui.sortDir > 0 ? ' ▲' : ' ▼') : '');
  });

  list.innerHTML = torrents.map((t) => {
    const [status, cls] = statusOf(t);
    const pct = ((t.checking ? t.checkProgress ?? 0 : t.progress) * 100).toFixed(1);
    const progressLabel = t.checking ? (t.checkProgress == null ? 'Проверка…' : 'Проверка ' + pct + '%') : pct + '%';
    // NOTE: CSP запрещает inline-обработчики (onclick=...) — только data-action,
    // клики разбирает делегированный слушатель на tbody (см. ниже).
    const btn = t.paused
      ? `<button data-action="resume" data-hash="${t.infoHash}" title="Возобновить" ${t.awaitingFileSelection ? 'disabled' : ''}>▶</button>`
      : `<button data-action="pause" data-hash="${t.infoHash}" title="Пауза">⏸</button>`;
    const rows = [`<tr class="${t.done ? 'done' : ''}">
      <td class="name" title="${esc(t.name)}" data-action="toggleFiles" data-hash="${t.infoHash}">${esc(t.name)}</td>
      <td>${fmtBytes(t.length)}</td>
      <td><div class="progress"><div style="width:${pct}%"></div></div><span>${progressLabel}</span></td>
      <td>${fmtSpeed(t.downloadSpeed)}</td>
      <td>${fmtSpeed(t.uploadSpeed)}</td>
      <td>${t.numPeers}</td>
      <td>${fmtEta(t.eta)}</td>
      <td class="${cls}">${status}</td>
      <td class="row-actions">${btn}
        <button data-action="chooseFiles" data-hash="${t.infoHash}" ${t.files.length ? '' : 'disabled'}>Файлы</button>
        <button data-action="recheck" data-hash="${t.infoHash}" title="Проверить (пересчитать хеши)">⟳</button>
        <button data-action="copyMagnet" data-hash="${t.infoHash}" title="Копировать magnet-ссылку">🔗</button>
        <button data-action="openFolder" data-hash="${t.infoHash}" title="Открыть папку загрузки">📂</button>
        <button data-action="remove" data-hash="${t.infoHash}" title="Удалить">✕</button></td>
    </tr>`];
    if (expanded.has(t.infoHash) && t.files.length) {
      rows.push(`<tr class="files-row"><td colspan="9"><div class="file-list">${t.files.map((f) => `
        <div class="file-item">
          <input type="checkbox" ${f.selected ? 'checked' : ''} data-action="setFile" data-hash="${t.infoHash}" data-index="${f.index}" title="Качать" />
          <span class="fname">${esc(f.name)}</span>
          <span class="fsize">${fmtBytes(f.length)}</span>
          ${f.playable && !t.awaitingFileSelection ? `<button data-action="play" data-hash="${t.infoHash}" data-index="${f.index}" title="Смотреть/слушать">▶</button>` : ''}
        </div>`).join('')}</div></td></tr>`);
    }
    return rows.join('');
  }).join('');
}

// делегированные обработчики строк (CSP не пускает inline onclick)
list.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.type === 'checkbox') return; // чекбоксы — через change
  const { action, hash, index } = el.dataset;
  if (action === 'toggleFiles') toggleFiles(hash);
  else if (action === 'chooseFiles') openFilePicker(lastData.torrents.find((t) => t.infoHash === hash));
  else if (action === 'copyMagnet') copyMagnet(hash);
  else if (action === 'recheck') recheck(hash);
  else if (action === 'openFolder') openTorrentFolder(hash);
  else if (action === 'play') play(hash, Number(index));
  else if (action === 'remove') askRemove(hash);
  else if (action === 'pause' || action === 'resume') act(action, hash);
});
list.addEventListener('change', (e) => {
  const el = e.target.closest('input[data-action="setFile"]');
  if (el) setFile(el.dataset.hash, Number(el.dataset.index), el.checked);
});

window.act = async (action, hash) => {
  render({ torrents: await window.api[action](hash), global: lastData.global });
};
window.toggleFiles = (hash) => { expanded.has(hash) ? expanded.delete(hash) : expanded.add(hash); render(lastData); };
window.setFile = async (hash, index, selected) => {
  render({ torrents: await window.api.setFile(hash, index, selected), global: lastData.global });
};

// ---------- file selection ----------
let filePicker = null;
const fileChoices = $('#filesChoices');
function openFilePicker(torrent, onClose = null) {
  if (!torrent?.files.length || filePicker) return false;
  const resume = torrent.awaitingFileSelection;
  filePicker = { torrent, resume, onClose, saving: false };
  fileChoices.innerHTML = torrent.files.map((file) => `
    <label class="file-item">
      <input type="checkbox" value="${file.index}" ${file.selected ? 'checked' : ''} />
      <span class="fname" title="${esc(file.path)}">${esc(file.path)}</span>
      <span class="fsize">${fmtBytes(file.length)}</span>
    </label>`).join('');
  $('#filesApply').textContent = resume ? 'Загрузить выбранное' : 'Применить';
  $('#filesCancel').textContent = resume ? 'Оставить на паузе' : 'Отмена';
  $('#filesModal').classList.remove('hidden');
  updateFileSummary();
  fileChoices.querySelector('input').focus();
  return true;
}
function selectedFileIndexes() {
  return Array.from(fileChoices.querySelectorAll('input:checked'), (input) => Number(input.value));
}
function updateFileSummary() {
  const { torrent, resume, saving } = filePicker;
  const selected = selectedFileIndexes();
  const bytes = selected.reduce((total, index) => total + torrent.files[index].length, 0);
  $('#filesSummary').textContent = `${selected.length} из ${torrent.files.length} · ${fmtBytes(bytes)}`;
  $('#filesApply').disabled = saving || (resume && !selected.length);
  fileChoices.inert = saving;
}
function toggleFileChoices(checked) {
  if (filePicker.saving) return;
  fileChoices.querySelectorAll('input').forEach((input) => { input.checked = checked; });
  updateFileSummary();
}
function closeFilePicker() {
  if (!filePicker || filePicker.saving) return;
  const { onClose, torrent } = filePicker;
  filePicker = null;
  $('#filesModal').classList.add('hidden');
  if (onClose) onClose();
  else if (!pendingAdd && addQueue.length) nextAdd();
  else list.querySelector(`[data-action="chooseFiles"][data-hash="${torrent.infoHash}"]`)?.focus();
}
fileChoices.addEventListener('change', updateFileSummary);
$('#filesSelectAll').onclick = () => toggleFileChoices(true);
$('#filesClearAll').onclick = () => toggleFileChoices(false);
$('#filesClose').onclick = closeFilePicker;
$('#filesCancel').onclick = closeFilePicker;
$('#filesApply').onclick = async () => {
  const picker = filePicker;
  const selected = selectedFileIndexes();
  picker.saving = true;
  updateFileSummary();
  try {
    const res = await window.api.setFiles(picker.torrent.infoHash, selected);
    if (!res.ok) throw new Error(res.error);
    render({ torrents: res.torrents, global: lastData.global });
    log(picker.resume ? 'Торрент добавлен, загружаются выбранные файлы' : 'Выбор файлов сохранён');
    picker.saving = false;
    closeFilePicker();
  } catch (e) {
    picker.saving = false;
    updateFileSummary();
    $('#filesSummary').textContent = e.message;
  }
};
window.play = (hash, index) => window.api.play(hash, index);
window.copyMagnet = (hash) => {
  const t = lastData.torrents.find((x) => x.infoHash === hash);
  if (t) { window.api.copy(t.magnetURI); log('Magnet-ссылка скопирована'); }
};
window.recheck = async (hash) => {
  log('Проверка торрента…');
  const res = await window.api.recheck(hash);
  if (!res.ok) log('Ошибка проверки: ' + res.error);
  refresh();
};
async function openTorrentFolder(hash) {
  const res = await window.api.openTorrentFolder(hash);
  if (!res.ok) log('Ошибка: ' + res.error);
}
$('#pauseAllBtn').onclick = async () => {
  render({ torrents: await window.api.pauseAll(), global: lastData.global });
  log('Все торренты остановлены');
};
$('#resumeAllBtn').onclick = async () => {
  render({ torrents: await window.api.resumeAll(), global: lastData.global });
  log('Все торренты запущены');
};

// ---------- remove confirmation ----------
let removeTarget = null;
window.askRemove = (hash) => {
  const t = lastData.torrents.find((x) => x.infoHash === hash);
  removeTarget = hash;
  $('#removeText').textContent = t ? t.name : hash;
  $('#removeFiles').checked = false;
  $('#removeModal').classList.remove('hidden');
};
function closeRemove() { removeTarget = null; $('#removeModal').classList.add('hidden'); }
$('#removeConfirm').onclick = async () => {
  const hash = removeTarget;
  const delFiles = $('#removeFiles').checked;
  closeRemove();
  if (!hash) return;
  const torrents = await window.api.remove(hash, delFiles);
  log(delFiles ? 'Торрент и загруженные файлы удалены' : 'Торрент удалён');
  render({ torrents, global: lastData.global });
};
$('#removeCancel').onclick = closeRemove;
$('#removeClose').onclick = closeRemove;

// ---------- graph ----------
const history = { down: [], up: [] };
const MAXN = 90;
function drawGraph(g) {
  history.down.push(g.downSpeed); history.up.push(g.upSpeed);
  if (history.down.length > MAXN) { history.down.shift(); history.up.shift(); }
  const cv = $('#graph');
  const ctx = cv.getContext('2d');
  cv.width = cv.clientWidth; cv.height = cv.clientHeight;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const max = Math.max(1024 * 100, ...history.down, ...history.up);
  const draw = (arr, color) => {
    ctx.beginPath();
    arr.forEach((v, i) => {
      const x = (i / (MAXN - 1)) * cv.width;
      const y = cv.height - (v / max) * (cv.height - 4) - 2;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
  };
  draw(history.down, '#4f8cff');
  draw(history.up, '#3ecf8e');
  const totalDown = lastData.torrents.reduce((s, t) => s + (t.downloaded || 0), 0);
  const totalUp = lastData.torrents.reduce((s, t) => s + (t.uploaded || 0), 0);
  $('#globalStats').innerHTML =
    `<span style="color:#4f8cff">↓ ${fmtSpeed(g.downSpeed)}</span> · ` +
    `<span style="color:#3ecf8e">↑ ${fmtSpeed(g.upSpeed)}</span><br>` +
    `Скачано ${fmtBytes(totalDown)} · Роздано ${fmtBytes(totalUp)}`;
}

// ---------- peers panel ----------
let peersTimer = null;
function setPeersOpen(open) {
  ui.peersOpen = open; saveUi();
  $('#peersPanel').classList.toggle('hidden', !open);
  $('#peersToggle').classList.toggle('active', open);
  if (open) {
    refreshPeers();
    peersTimer = setInterval(refreshPeers, 1000);
  } else if (peersTimer) {
    clearInterval(peersTimer); peersTimer = null;
  }
}
async function refreshPeers() {
  if (!ui.peersOpen) return;
  try {
    const hash = expanded.size ? [...expanded][0] : null; // пиры раскрытого торрента, иначе все
    const peers = await window.api.peers(hash);
    const t = hash && lastData.torrents.find((x) => x.infoHash === hash);
    $('#peersTitle').textContent = 'Пиры' + (t ? ': ' + t.name : (hash ? '' : ' (все торренты)'));
    $('#peersEmpty').style.display = peers.length ? 'none' : 'block';
    $('#peersList').innerHTML = peers.slice(0, 200).map((p) => `
      <tr><td>${esc(p.address)}</td><td>${fmtSpeed(p.down)}</td><td>${fmtSpeed(p.up)}</td></tr>`).join('');
  } catch { /* keep UI alive */ }
}
$('#peersToggle').onclick = () => setPeersOpen(!ui.peersOpen);
if (ui.peersOpen) setPeersOpen(true);

// ---------- actions ----------
// Диалог добавления: предлагает папку загрузки по умолчанию, пользователь
// подтверждает или меняет путь. Несколько файлов разом — очередь.
const addQueue = [];
let pendingAdd = null; // { kind: 'magnet'|'buffer', uri?, buf?, label }
let waitingForFiles = false;
function askAddPath(pending) {
  if (!pendingAdd && !addQueue.length) $('#addPath').value = ''; // новая порция — путь по умолчанию
  addQueue.push(pending);
  if (!pendingAdd && !filePicker) nextAdd();
}
async function nextAdd() {
  pendingAdd = addQueue.shift() || null;
  const cur = pendingAdd;
  if (!cur) { $('#addModal').classList.add('hidden'); return; }
  $('#addWhat').textContent = cur.label + (addQueue.length ? ` (в очереди ещё: ${addQueue.length})` : '');
  if (!$('#addPath').value) {
    const s = await window.api.settingsGet();
    if (pendingAdd !== cur) return; // диалог закрыли/сменили, пока ждали настройки
    $('#addPath').value = s.downloadDir;
  }
  if (pendingAdd !== cur) return;
  $('#addModal').classList.remove('hidden');
}
$('#addBrowse').onclick = async () => {
  const dir = await window.api.browseDir();
  if (dir) $('#addPath').value = dir;
};
$('#addConfirm').onclick = async () => {
  const p = pendingAdd;
  if (!p || waitingForFiles) return;
  const dir = $('#addPath').value.trim();
  const addModal = $('#addModal');
  waitingForFiles = true;
  addModal.setAttribute('aria-busy', 'true');
  $('#addWhat').textContent = 'Получение списка файлов…';
  addModal.querySelectorAll('button, input').forEach((el) => { el.disabled = true; });
  try {
    const res = p.kind === 'magnet'
      ? await window.api.addMagnet(p.uri, dir || undefined)
      : await window.api.addBuffer(p.buf, dir || undefined);
    if (res.torrent?.awaitingFileSelection && openFilePicker(res.torrent, nextAdd)) {
      addModal.classList.add('hidden');
      return;
    }
    if (!res.ok && res.infoHash) {
      log('Когда появятся метаданные, откройте «Файлы» и подтвердите выбор.');
    } else {
      log(res.ok ? (res.dup ? 'Уже добавлен' : 'Торрент добавлен') : 'Ошибка: ' + res.error);
    }
  } catch (e) {
    log('Ошибка добавления: ' + e.message);
  } finally {
    waitingForFiles = false;
    addModal.removeAttribute('aria-busy');
    addModal.querySelectorAll('button, input').forEach((el) => { el.disabled = false; });
  }
  nextAdd();
  refresh();
};
$('#addCancel').onclick = () => nextAdd(); // пропустить текущий
$('#addClose').onclick = () => { addQueue.length = 0; nextAdd(); }; // отменить всё

$('#addMagnetBtn').onclick = addMagnet;
$('#magnet').addEventListener('keydown', (e) => { if (e.key === 'Enter') addMagnet(); });
function addMagnet() {
  const uri = $('#magnet').value.trim();
  if (!uri.startsWith('magnet:')) { log('Это не magnet-ссылка'); return; }
  $('#magnet').value = '';
  askAddPath({ kind: 'magnet', uri, label: uri.length > 90 ? uri.slice(0, 90) + '…' : uri });
}

$('#addFileBtn').onclick = async () => {
  const res = await window.api.pickTorrentFile();
  if (res.ok) askAddPath({ kind: 'buffer', buf: res.buf, label: res.name });
  else if (res.error !== 'cancelled') log('Ошибка: ' + res.error);
};

// .torrent файл / magnet-ссылка, открытые через ассоциацию (двойной клик,
// протокол magnet: из браузера)
window.api.onOpenTorrentFile((f) => {
  if (f.kind === 'magnet') {
    askAddPath({ kind: 'magnet', uri: f.uri, label: f.uri.length > 90 ? f.uri.slice(0, 90) + '…' : f.uri });
  } else {
    log('Получен торрент-файл: ' + f.name);
    askAddPath({ kind: 'buffer', buf: new Uint8Array(f.buf), label: f.name });
  }
});
$('#openFolderBtn').onclick = () => window.api.openFolder();

$('#seedBtn').onclick = async () => {
  const kind = confirm('Раздать папку? (ОК — папка, Отмена — файлы)') ? 'folder' : 'file';
  log('Создание торрента…');
  const res = await window.api.seed(kind);
  if (res.ok) {
    log('Раздаётся: ' + res.name + ' — magnet-ссылка скопирована');
    window.api.copy(res.magnetURI);
    refresh();
  } else if (res.error !== 'cancelled') log('Ошибка: ' + res.error);
};

window.api.about().then((info) => {
  $('#appVersion').textContent = 'v' + info.version;
});

// ---------- about ----------
$('#aboutBtn').onclick = async () => {
  const info = await window.api.about();
  $('#aboutTitle').textContent = 'KDE Torrent v' + info.version;
  $('#aboutContent').innerHTML = renderChangelog(info.changelog);
  $('#aboutModal').classList.remove('hidden');
};
$('#aboutClose').onclick = () => $('#aboutModal').classList.add('hidden');
$('#aboutModal').onclick = (e) => { if (e.target.id === 'aboutModal') $('#aboutModal').classList.add('hidden'); };
$('#ghLink').onclick = (e) => {
  e.preventDefault();
  window.api.openUrl('https://github.com/mcmot1/kde-torrent');
};

$('#checkUpdatesBtn').onclick = async () => {
  const btn = $('#checkUpdatesBtn');
  btn.disabled = true;
  $('#updateStatus').textContent = 'Проверяю…';
  const res = await window.api.checkUpdates();
  btn.disabled = false;
  if (res.ok) {
    $('#updateStatus').textContent = res.version
      ? 'Найдена новая версия v' + res.version + ' — скачиваю…'
      : 'У вас последняя версия';
  } else {
    $('#updateStatus').textContent = res.error;
  }
};

function renderChangelog(md) {
  let inList = false;
  return md.split(/\r?\n/).map((line) => {
    const close = inList ? '</ul>' : '';
    if (line.startsWith('## ')) { inList = false; return close + `<h3>${esc(line.slice(3))}</h3>`; }
    if (line.startsWith('# ')) { return close + `<h3>${esc(line.slice(2))}</h3>`; }
    if (line.startsWith('- ')) {
      const out = (inList ? '' : '<ul>') + `<li>${esc(line.slice(2))}</li>`;
      inList = true;
      return out;
    }
    if (inList) { inList = false; return '</ul>'; }
    return line.trim() ? `<p>${esc(line)}</p>` : '';
  }).join('') + (inList ? '</ul>' : '');
}

// ---------- settings ----------
$('#settingsBtn').onclick = () => $('#settingsPanel').classList.toggle('hidden');
$('#browseDownloadDir').onclick = async () => {
  const p = await window.api.browseDir();
  if (p) $('#setDownloadDir').value = p;
};
$('#browseWatchFolder').onclick = async () => {
  const p = await window.api.browseDir();
  if (p) $('#setWatchFolder').value = p;
};
$('#saveSettingsBtn').onclick = async () => {
  const patch = {
    downloadDir: $('#setDownloadDir').value.trim() || null,
    watchFolder: $('#setWatchFolder').value.trim(),
    maxConns: Math.max(10, Math.min(40, Number($('#setMaxConns').value) || 30)),
    downLimit: Number($('#setDownLimit').value) || 0,
    upLimit: Number($('#setUpLimit').value) || 0,
    updateRepo: $('#setUpdateRepo').value.trim(),
  };
  await window.api.settingsSet(patch);
  const faWant = $('#setFileAssoc').checked;
  const fa = await window.api.fileAssocSet(faWant);
  $('#setFileAssoc').checked = fa.state; // показываем реальное состояние
  if (fa.state === faWant) log('Настройки сохранены');
  else if (fa.blocked) log('Настройки сохранены. Windows открывает .torrent другой программой — подтвердите выбор KDE Torrent в системном диалоге');
  else log('Настройки сохранены, но ассоциацию .torrent изменить не удалось');
};
window.api.settingsGet().then((s) => {
  $('#setDownloadDir').value = s.downloadDir || '';
  $('#setWatchFolder').value = s.watchFolder || '';
  $('#setMaxConns').value = s.maxConns || 30;
  $('#setDownLimit').value = s.downLimit || 0;
  $('#setUpLimit').value = s.upLimit || 0;
  $('#setUpdateRepo').value = s.updateRepo || '';
});
window.api.fileAssocGet().then((v) => { $('#setFileAssoc').checked = v; });

// ---------- filters / search / sorting ----------
document.querySelectorAll('#filters button').forEach((b) => {
  if (b.dataset.f === ui.filter) {
    document.querySelectorAll('#filters button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
  }
  b.onclick = () => {
    document.querySelectorAll('#filters button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    ui.filter = b.dataset.f; saveUi(); render(lastData);
  };
});
$('#search').value = ui.search;
$('#search').addEventListener('input', (e) => { ui.search = e.target.value; saveUi(); render(lastData); });
document.querySelectorAll('#thead th').forEach((th) => {
  th.onclick = () => {
    const k = th.dataset.k;
    if (ui.sortKey === k) ui.sortDir *= -1; else { ui.sortKey = k; ui.sortDir = 1; }
    saveUi(); render(lastData);
  };
});

// ---------- drag & drop ----------
const overlay = $('#dropOverlay');
let dragCounter = 0;
document.addEventListener('dragenter', (e) => { e.preventDefault(); dragCounter++; overlay.classList.remove('hidden'); });
document.addEventListener('dragleave', () => { if (--dragCounter <= 0) { dragCounter = 0; overlay.classList.add('hidden'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragCounter = 0; overlay.classList.add('hidden');
  const text = e.dataTransfer.getData('text');
  if (text && text.startsWith('magnet:')) {
    askAddPath({ kind: 'magnet', uri: text, label: text.length > 90 ? text.slice(0, 90) + '…' : text });
    return;
  }
  for (const file of e.dataTransfer.files) {
    if (file.name.toLowerCase().endsWith('.torrent')) {
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        askAddPath({ kind: 'buffer', buf, label: file.name });
      } catch (err) {
        log('Ошибка добавления: ' + err.message);
      }
    }
  }
});

// ---------- hotkeys ----------
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== $('#search')) { e.preventDefault(); $('#search').focus(); }
  if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); $('#magnet').focus(); }
  if (e.key === 'Escape') {
    if (filePicker) { closeFilePicker(); return; }
    if (!$('#addModal').classList.contains('hidden')) { if (!waitingForFiles) nextAdd(); return; }
    if (!$('#removeModal').classList.contains('hidden')) { closeRemove(); return; }
    if (!$('#aboutModal').classList.contains('hidden')) { $('#aboutModal').classList.add('hidden'); return; }
    $('#search').value = ''; ui.search = ''; saveUi(); render(lastData); $('#search').blur();
  }
});

function log(msg) {
  $('#log').textContent = msg || '';
  try { window.api.logMsg(msg); } catch { /* ignore */ }
}

window.api.onTorrents((torrents) => render({ torrents, global: lastData.global }));
window.api.onLog(log);

async function refresh() {
  try {
    const data = await window.api.stats();
    render(data);
    drawGraph(data.global);
  } catch (e) { /* keep UI alive */ }
}
setInterval(refresh, 1000);
refresh();
