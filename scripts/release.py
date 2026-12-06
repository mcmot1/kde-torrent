import json
import os
import sys
import urllib.request

TOKEN = sys.argv[1]
OWNER, REPO, TAG = 'mcmot1', 'kde-torrent', 'v0.4.2'
BUILD_DIR = r'C:\Temp\kdetorrent-dist'
API = f'https://api.github.com/repos/{OWNER}/{REPO}'

def req(url, method='GET', data=None, ctype='application/json', raw=None):
    r = urllib.request.Request(url, method=method)
    r.add_header('Authorization', f'token {TOKEN}')
    if ctype:
        r.add_header('Content-Type', ctype)
    body = raw if raw is not None else (json.dumps(data).encode() if data is not None else None)
    return json.load(urllib.request.urlopen(r, body))

body = """## KDE Torrent v0.4.2

- Проект опубликован на GitHub: github.com/mcmot1/kde-torrent
- Автообновление настроено на этот репозиторий
- Конфигурация публикации для electron-updater (latest.yml)

Полная история в CHANGELOG.md."""

rel = req(API + '/releases', 'POST', {
    'tag_name': TAG, 'name': 'KDE Torrent v0.4.2',
    'body': body, 'draft': False, 'prerelease': False,
})
upload_base = rel['upload_url'].split('{')[0]
print('Release created:', rel['html_url'])

assets = [
    ('latest.yml', 'latest.yml'),
    ('KDE Torrent Setup 0.4.2.exe', 'KDE Torrent Setup 0.4.2.exe'),
    ('KDE Torrent Setup 0.4.2.exe.blockmap', 'KDE Torrent Setup 0.4.2.exe.blockmap'),
]
for fname, aname in assets:
    path = os.path.join(BUILD_DIR, fname)
    with open(path, 'rb') as f:
        data = f.read()
    url = upload_base + f'?name={urllib.parse.quote(aname)}'
    req(url, 'POST', ctype='application/octet-stream', raw=data)
    print('Uploaded:', aname, len(data), 'bytes')

print('DONE')
