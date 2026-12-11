# KDE Torrent

![Релиз](https://img.shields.io/github/v/release/mcmot1/kde-torrent)
![Лицензия](https://img.shields.io/badge/license-MIT-blue)
![Платформа](https://img.shields.io/badge/platform-Windows-0078d4)

Десктопный торрент‑клиент для Windows на **Electron + WebTorrent**. Полностью русскоязычный интерфейс, тёмная тема, стриминг видео во время загрузки.

> **English:** Desktop torrent client for Windows built on Electron + WebTorrent, with streaming playback during download. See the full description [below](#english).

![Скриншот](docs/screenshot.png)

## Возможности

- Скачивание по magnet‑ссылкам и `.torrent` файлам (drag‑and‑drop в окно)
- Встроенный плеер: стриминг видео/аудио во время загрузки, с перемоткой
- Пауза, возобновление, удаление, копирование magnet‑ссылки
- Выборочная загрузка файлов. При добавлении подтвердите список файлов до начала загрузки. Чтобы изменить выбор позже, нажмите «Файлы» в строке торрента.
- Поиск, фильтры по статусу, сортировка по колонкам
- График скорости и сессионная статистика (скачано/роздано)
- Создание собственного торрента из файла или папки (раздача)
- Watch‑папка: новые `.torrent` файлы автоматически попадают в очередь на подтверждение загрузки
- Системный трей, уведомления о завершении, прогресс в панели задач
- Сохранение торрентов и размера окна между запусками
- Ограничение скорости загрузки и отдачи (КБ/с)
- Автоматическая проверка обновлений (GitHub Releases)

## Установка

Скачайте установщик из [последнего релиза](https://github.com/mcmot1/kde-torrent/releases/latest) — файл `KDE Torrent Setup X.X.X.exe`. Мастер установки на русском, позволяет выбрать папку и создаёт ярлык на рабочем столе.

## Разработка

```bash
npm install      # установка зависимостей
npm start        # запуск приложения
npm run snapshot # снимок версии кода (хранятся 2 последних)
npm run dist     # сборка установщика .exe в dist/
```

`tools/node` — portable Node.js, используемый сборочным скриптом, если системный node недоступен или является Electron‑обёрткой.

## Релизы и автообновление

Установленное приложение проверяет новые релизы на GitHub при запуске (и по кнопке в «О программе»), скачивает и предлагает установить. Выпуск релиза: поднять версию в `package.json`, обновить `CHANGELOG.md`, собрать `npm run dist` и загрузить файлы через `scripts/release.py`.

## История версий

См. [CHANGELOG.md](CHANGELOG.md) (доступна также в приложении: кнопка ⓘ).

## Лицензия

MIT

---

## English

Desktop torrent client for Windows built on **Electron + WebTorrent**. Russian-language UI, dark theme, video streaming while downloading.

### Features

- Download via magnet links and .torrent files (drag & drop into the window)
- Built-in player: streams video/audio while downloading, with seek support
- Pause, resume, remove, copy magnet link
- Select files before starting a download, or change the selection from the torrent's Files button.
- Search, status filters, sortable columns
- Speed graph and session statistics (downloaded/uploaded)
- Create your own torrent from a file or folder (seeding)
- Watch folder: queues new .torrent files for confirmation
- System tray, completion notifications, taskbar progress
- Torrents and window size persist between launches
- Download and upload speed limits (KB/s)
- Automatic update checks via GitHub Releases

### Installation

Download the installer from the [latest release](https://github.com/mcmot1/kde-torrent/releases/latest) — the `KDE Torrent Setup X.X.X.exe` file. The setup wizard lets you choose the install directory and creates a desktop shortcut.

### Development

```bash
npm install      # install dependencies
npm start        # run the app
npm run snapshot # code snapshot (last 2 versions kept)
npm run dist     # build the .exe installer into dist/
```

### License

MIT
