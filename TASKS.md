# Задачи для Kimi CLI — проект KDE Torrent

## Контекст проекта

Десктопный торрент-клиент: **Electron 33 + WebTorrent 3.0.21**, русскоязычный интерфейс, тёмная тема.
Репозиторий: https://github.com/mcmot1/kde-torrent
Рабочая папка: `E:\Work\Progs\kde_torrent`
Текущая версия: **0.4.11** (см. `package.json`, история в `CHANGELOG.md`).

### Структура

- `main.js` — main-процесс: WebTorrent-клиент (динамический `await import('webtorrent')`), IPC, трей, уведомления, стрим-сервер плеера, watch-папка, сохранение состояния (`state.json`), настройки (`settings.json`), автообновление (electron-updater), window-state, диагностика (`app.log`, `crash.log`, addtest).
- `preload.js` — contextBridge API.
- `renderer/` — `index.html`, `app.js`, `style.css`, `player.html`, `player.js`.
- `scripts/` — `build.js` (сборка), `snapshot.js` (снимки версий в `versions/vX.Y.Z`, хранит 2 последние), `release.py` (релиз на GitHub), `add-test.js`, `net-test.js` (чисто Node-тесты WebTorrent).
- `versions/` — снимки кода последних 2 версий.

### КРИТИЧЕСКИ ВАЖНО: особенности окружения

1. **`node` в shell — это `C:\Kimi\Kimi.exe` в режиме ELECTRON_RUN_AS_NODE=1** (Electron-as-node). Он «съедает» флаги `--win` и ломает electron-builder. Настоящий portable Node.js v26.14.0 лежит в `tools/node/node.exe` — используй его для проверок синтаксиса (`--check`) и скриптов.
2. **Переменная `ELECTRON_RUN_AS_NODE=1` есть в env оболочки.** При запуске упакованного приложения из shell оно работает как Node-скрипт и мгновенно завершается с кодом 0 — это НЕ баг приложения. Перед запуском удаляй переменную из окружения (в PowerShell: `Remove-Item Env:ELECTRON_RUN_AS_NODE`).
3. **`launch.js` удаляет ELECTRON_RUN_AS_NODE** и запускает Electron — поэтому `npm start` / `npm run dev` работают.
4. **Unix-утилиты (ls, grep, basename) могут отсутствовать в PATH** — добавляй `export PATH="/c/Program Files/Git/usr/bin:$PATH"` в начало каждой команды.
5. **Electron в `node_modules/electron/dist` скачан вручную** (install.js неполно качал). `node_modules/electron/path.txt` содержит `electron.exe`. Не переустанавливай зависимости без нужды.
6. **Нативный модуль `fs-native-extensions` несовместим с Electron ABI** (жёсткий краш exit 127). В `main.js` он заменён JS-заглушкой через `require.cache` до импорта WebTorrent. Не удаляй этот код.
7. **Сборка**: `npm run dist` собирает в `C:\Temp\kdetorrent-dist` и копирует exe в `dist/`. Фоновые процессы могут блокировать файлы — если сборка падает на блокировках, ищи держателя через Handle (Sysinternals, лежит в `%TEMP%\Handle\handle64.exe`).
8. **`scripts/build.js` автоматически перезапускает себя под `tools/node/node.exe`** (проверяет `process.versions.electron`).
9. **userData приложения**: `C:\Users\mcmot\AppData\Roaming\kde-torrent` (имя папки «kde-torrent»). Там: `settings.json`, `state.json`, `window-state.json`, `app.log` (все UI-сообщения + события main), `crash.log` (uncaughtException), `addtest.log` (диагностический режим).
10. **Установлено в `C:\Program Files\KDE Torrent`** (NSIS, тихая установка: `"./dist/KDE Torrent Setup X.Y.Z.exe" /S`, предварительно `taskkill /IM "KDE Torrent.exe" /F`).

### Цикл версии (всегда соблюдать)

1. Бамп `version` в `package.json` + запись в `CHANGELOG.md`.
2. `npm run snapshot` (снимок в `versions/`, хранит 2 последние).
3. `git add -A && git commit -m "..." && git push <токен>@github.com/mcmot1/kde-torrent.git main`
4. `npm run dist`
5. `python scripts/release.py <токен> vX.Y.Z` (создаёт релиз, заливает exe/latest.yml/blockmap)
6. Удалить предыдущий exe из `dist/`.
7. Тихая установка + проверка `app.asar` по дате/размеру.

Токен GitHub спрашивай у пользователя (старый `ghp_sbM3...` мог быть отозван).

### Диагностический режим

`KDE_ADDTEST=1` (env) или `--addtest` (только dev-режим): добавляет торренты из `F:\Фильмы\torrent` через `addTorrent` и пишет `addtest.log` + тики списка торрентов; сам завершается через 60 секунд. Перед релизом в прод убедись, что режим безвреден для обычного пользователя (он активируется только по env/флагу).

## Текущее состояние (что уже исправлено)

- **0.4.10**: КРИТИЧЕСКИЙ БАГ — `client.get()` в WebTorrent 3.x асинхронный, без `await` возвращал Promise (всегда truthy), поэтому `addTorrent` всегда отвечал «дубликат» и ничего не добавлял. Исправлено на `await c.get(input)`. Проверено dev-тестом: торрент добавляется, `client.torrents=1`, `state.json` создаётся.
- 0.4.9: UI-логи проброшены в `app.log` (`[UI] ...`), отлов ошибок drag-and-drop.
- 0.4.8: честная ошибка вместо ложного «Торрент добавлен» (таймаут/ошибка торрента), app.log, защита stats.
- 0.4.7: фикс краша fs-native-extensions, нативные лимиты скорости WebTorrent.

## Задачи

Статус пакета 1: задачи 1–4 **выполнены** (версия 0.4.11), задача 5 **пропущена** (нет 50+ торрентов для замера).

### Задача 1 (выполнена). Унифицировать сообщение «Уже добавлен» в UI

Сделано во всех четырёх сценариях: `addMagnet`, `addFileBtn`, drop для magnet (`renderer/app.js:284`) и для .torrent файлов (`renderer/app.js:292`).

### Задача 2 (выполнена). Ротация логов

Реализовано: `rotateLog()` в `main.js` (строки 23–28) — файл больше ~1 МБ переименовывается в `.1` с перезаписью старого.

### Задача 3 (выполнена). Скриншот в docs/screenshot.png

Сделано: selftest ждёт 2,5 с после загрузки окна, свежий снимок в `docs/screenshot.png`.

### Задача 4 (выполнена). Проверка восстановления торрентов после перезапуска

Проверено: после полного перезапуска торрент восстановился из `state.json` и продолжил загрузку (33,6%, 6 пиров). Исправление не потребовалось.

### Задача 5 (пропущена). Производительность рендера на 50+ торрентах

Нет подтверждённой проблемы — рендер не меняли.

## Задачи (пакет 2)

### Задача 6. Проверка торрентов (пересчёт хешей, «force recheck»)

Добавить кнопку «Проверить» в действиях строки торрента (рядом с ▶/⏸/🔗/✕ в `renderer/app.js`). Семантика как «Force recheck» в qBittorrent: пересчитать хеши существующих данных на диске, скорректировать прогресс и продолжить докачку недостающих кусков.

Технические заметки:
- У WebTorrent нет публичного recheck API. Рекомендуемая реализация: сохранить `magnetURI` и состояние (`pausedSet`, `deselectedMap`), выполнить `client.remove(hash, { destroyStore: false })` (без удаления данных!), затем повторно `addTorrent(magnet)` — при добавлении WebTorrent верифицирует существующие данные на диске (подтверждено практикой: частичные файлы в F:\Фильмы продолжали качаться с правильного прогресса). После повторного добавления восстановить паузу/выбор файлов.
- Альтернатива (по желанию): исследовать внутренние механизмы верификации в `node_modules/webtorrent/lib/torrent.js` и вызвать их напрямую без переустановки торрента.
- IPC: `ipcMain.handle('recheck', ...)` в `main.js`, метод в `preload.js`, вызов из `renderer/app.js`. По завершении — сообщение в лог «Проверка торрента завершена: <имя>» (через `send('log', ...)`).

### Задача 7. Панель пиров внизу окна

Под графиком скорости (в области `footer` или прямо под ним) сделать сворачиваемую панель «Пиры»: у каждого подключённого пира показывать адрес и скорости загрузки/отдачи — пользователь хочет видеть, «от кого и с какой скоростью качается торрент».

Технические заметки:
- Данные в `main.js`: `torrent.wires` — массив подключённых пиров. Проверь в `node_modules/bittorrent-protocol` реально доступные поля: ожидаются `wire.peerAddress` (ip:port), возможно `wire.peerId`, и методы `wire.downloadSpeed()`, `wire.uploadSpeed()`. Если `peerAddress` недоступен — graceful fallback (показывать peerId или «—», без падения).
- Не тащить пиров в каждый тик `stats` — отдельный IPC `ipcMain.handle('peers', (_e, hash) => …)`, который renderer вызывает раз в секунду только когда панель открыта.
- UX: панель показывает пиры торрента с раскрытым списком файлов (существующий `expanded` в `renderer/app.js`); если ни один не раскрыт — агрегировать пиры всех торрентов. Кнопка-переключатель «Пиры» для показа/скрытия панели, состояние в `localStorage`.
- Столбцы: Адрес, ↓ скорость, ↑ скорость; сортировка по ↓ по убыванию; пустое состояние — «Нет подключённых пиров». Тёмная тема, ограниченная высота с прокруткой (например, max-height ~150px).

## Как проверять работу

- Синтаксис: `tools/node/node.exe --check main.js` (и другие файлы).
- Запуск dev: `npm start` (окно), selftest: `npm run dev`.
- Диагностика добавления: `KDE_ADDTEST=1 node launch.js` (dev) — лог в userData `addtest.log`, ждёт 60 сек и сам закрывается.
- Упакованное приложение из shell запускать только с очищенным `ELECTRON_RUN_AS_NODE`.
- Логи: `app.log`, `crash.log`, `addtest.log`, `state.json` в `C:\Users\mcmot\AppData\Roaming\kde-torrent`.
