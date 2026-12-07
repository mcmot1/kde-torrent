import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

TOKEN = sys.argv[1]
TAG = sys.argv[2] if len(sys.argv) > 2 else 'v0.4.3'
VER = TAG.lstrip('v')
OWNER, REPO = 'mcmot1', 'kde-torrent'
BUILD_DIR = r'C:\Temp\kdetorrent-dist'
API = f'https://api.github.com/repos/{OWNER}/{REPO}'

def req(url, method='GET', data=None, ctype='application/json', raw=None):
    r = urllib.request.Request(url, method=method)
    r.add_header('Authorization', f'token {TOKEN}')
    if ctype:
        r.add_header('Content-Type', ctype)
    body = raw if raw is not None else (json.dumps(data).encode() if data is not None else None)
    return json.load(urllib.request.urlopen(r, body))

def yml_exe_name():
    # electron-builder в latest.yml может писать имя файла иначе, чем файл на
    # диске (пробелы → дефисы). Имена ассетов на релизе должны совпадать с
    # latest.yml, иначе electron-updater получит 404.
    try:
        with open(os.path.join(BUILD_DIR, 'latest.yml'), encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line.startswith('- url:'):
                    return line.split(':', 1)[1].strip()
    except OSError:
        pass
    return f'KDE Torrent Setup {VER}.exe'  # запасной вариант

def upload_assets(rel, names):
    # удаляем одноимённые ассеты, чтобы повторный прогон не падал с 422
    existing = req(rel['url'] + '/assets')
    for a in existing:
        if a['name'] in {an for _, an in names}:
            req(a['url'], 'DELETE')
            print('Removed old asset:', a['name'])
    upload_base = rel['upload_url'].split('{')[0]
    for fname, aname in names:
        path = os.path.join(BUILD_DIR, fname)
        with open(path, 'rb') as f:
            data = f.read()
        url = upload_base + f'?name={urllib.parse.quote(aname)}'
        req(url, 'POST', ctype='application/octet-stream', raw=data)
        print('Uploaded:', aname, len(data), 'bytes')

exe_name = yml_exe_name()
local_exe = f'KDE Torrent Setup {VER}.exe'
assets = [
    ('latest.yml', 'latest.yml'),
    (local_exe, exe_name),
    (local_exe + '.blockmap', exe_name + '.blockmap'),
]

try:
    body = f"""## KDE Torrent {TAG}

См. CHANGELOG.md в репозитории — полная история изменений."""
    rel = req(API + '/releases', 'POST', {
        'tag_name': TAG, 'name': f'KDE Torrent {TAG}',
        'body': body, 'draft': False, 'prerelease': False,
    })
    print('Release created:', rel['html_url'])
    upload_assets(rel, assets)
except urllib.error.HTTPError as e:
    if e.code != 422:
        raise
    # релиз с таким тегом уже есть — докидываем недостающие ассеты
    print('Release exists, uploading assets to it')
    rels = req(API + f'/releases/tags/{TAG}')
    upload_assets(rels, assets)

print('DONE')
