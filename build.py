"""Build the installable Month Ledger web app from the Claude artifact page.

The artifact page (~/.claude/scratch/month-ledger/month-ledger.html) stays the single source.
This script wraps it in a full document with iPhone app tags, a manifest and an offline
service worker, and writes everything to docs/, the folder GitHub Pages serves. Run it again after every page change.
"""
import hashlib, json, os, re, shutil, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.environ.get('SRC_PAGE') or os.path.expanduser('~/.claude/scratch/month-ledger/month-ledger.html')
# OUT_DIR and SYNC_CONFIG let a test build point somewhere else (for example at a local stand-in server)
OUT = os.environ.get('OUT_DIR') or os.path.join(HERE, 'docs')  # GitHub Pages serves docs/
SYNC_CONFIG = os.environ.get('SYNC_CONFIG') or os.path.join(HERE, 'sync', 'config.json')
ICONS = ['icon-32.png', 'icon-180.png', 'icon-192.png', 'icon-512.png']

page = open(SRC, encoding='utf-8').read()

# Shared ledger: the app-only sync layer. It is pasted inside the page's own script block, after the page has
# started, so it can use the page's state and helpers. sync/config.json holds the project URL and its
# publishable key; both are public by design (the key only reaches what the database function allows).
# Without that file the app is built exactly as before, with no sharing.
if os.path.exists(SYNC_CONFIG):
    cfg = json.load(open(SYNC_CONFIG))
    assert not cfg['key'].startswith('sb_secret') and not cfg['key'].startswith('eyJ'), 'use the publishable key, never a secret or legacy key'
    js = open(os.path.join(HERE, 'sync', 'sync.js'), encoding='utf-8').read()
    js = js.replace('__SY_URL__', cfg['url'].rstrip('/')).replace('__SY_KEY__', cfg['key'])
    # Receipt reader: the scan button of the Items sheet. It is left out until "scan": true is set in the config, which is
    # done once the project's read-receipt function has its key and has read a real receipt.
    if cfg.get('scan'):
        js += '\n' + open(os.path.join(HERE, 'sync', 'scan.js'), encoding='utf-8').read()
        for need in ("let fItems=[],fIcur='',itWork=[],itCur='';", 'function drawItems(', 'const cleanItems=', 'id="it-x"', 'function openItems(', 'const itemCount='):
            assert need in page, 'page no longer has: ' + need
    # every page name the sync layer leans on must still exist; fail the build loudly if the page moved on
    for need in ('function saveLocal(', 'function vSettings(', 'const loadSettings=', 'function clean(', 'const STATUS=',
                 'const allTx=', 'const ymOf=', 'const sic=', '<div class="setw">', 'Budgets, categories and currency stay.',
                 "people:'", 'function rebuild(', 'const setFmt=', 'function render(', 'function openWho(', "let who=''"):
        assert need in page, 'page no longer has: ' + need
    start = 'applyTheme();rebuild();setFmt();route();connect();\n}\n</script>'
    assert page.count(start) == 1, 'page start-up line not found'
    page = page.replace(start, 'applyTheme();rebuild();setFmt();route();connect();\n' + js + '}\n</script>')
    sheet = open(os.path.join(HERE, 'sync', 'sheet.html'), encoding='utf-8').read()
    assert page.count('\n<script>') == 1, 'expected one script block in the page'
    i = page.index('\n<script>')
    page = page[:i] + '\n' + sheet + page[i:]

# artifact-only head lines: the viewer hint and the web font (the iPhone uses SF, and the app must work offline)
page = page.replace('<meta name="claude:viewport-fit-sides" content="cover">\n', '')
page = re.sub(r'<link rel="preconnect" href="https://fonts.googleapis.com">\n<link href="https://fonts.googleapis.com/[^"]*" rel="stylesheet">\n', '', page)
assert 'fonts.googleapis' not in page, 'web font link not removed'

# outside Claude the page keeps its data in the phone's storage
page = page.replace("local:'Saved in this browser only'", "local:'Saved on this device'")

# app-only layout: room for the status bar, no double-tap zoom on controls, sheets below the status bar
APP_CSS = """img{max-width:100%}
button,a,label,input,select,summary{touch-action:manipulation}
main{padding-top:calc(24px + env(safe-area-inset-top,0px))}
@media(min-width:860px){.side{top:calc(12px + env(safe-area-inset-top,0px))}}
@media(max-width:600px){dialog{max-height:calc(100svh - 20px - env(safe-area-inset-top,0px) - var(--kb,0px))}}
.sbody{display:grid;gap:18px}
.fr .scode{font:13px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0;text-transform:uppercase}
"""
head_end = page.index('</style>') + len('</style>')
head_part, body_part = page[:head_end].replace('</style>', APP_CSS + '</style>'), page[head_end:]

HEAD = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Ledger">
<meta name="theme-color" content="#f2f2f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="icon-180.png">
<link rel="icon" href="icon-32.png">
<link rel="manifest" href="manifest.webmanifest">
"""
TAIL = """
<script>
if('serviceWorker' in navigator)addEventListener('load',()=>{navigator.serviceWorker.register('sw.js').catch(()=>{})});
try{navigator.storage&&navigator.storage.persist&&navigator.storage.persist()}catch(e){}
</script>
</body>
</html>
"""
html = HEAD + head_part + '\n</head>\n<body>' + body_part + TAIL

# Version, shown in Settings: 1.0.N, where N goes up by one with every update that ships. The first commit was 1.0.0 and
# every update lands on main as one commit, so the next N is the number of commits on origin/main today.
# The number is raised only when the built app differs from the one already in the output folder, so building twice,
# or building again after a merge, never skips a number. It is written into the page file itself, because the Claude
# copies are published from that same file and must show the same version.
# A test build (OUT_DIR set) leaves the page file alone unless STAMP=1.
VER_RE = re.compile(r"const VER='(\d+\.\d+\.\d+)';")
assert len(VER_RE.findall(html)) == 1, 'the page needs exactly one const VER line'
app_version = VER_RE.search(html).group(1)
index_path = os.path.join(OUT, 'index.html')
shipped = open(index_path, encoding='utf-8').read() if os.path.exists(index_path) else None
if html != shipped and (not os.environ.get('OUT_DIR') or os.environ.get('STAMP') == '1'):
    try:
        subprocess.run(['git', '-C', HERE, 'fetch', '-q', 'origin', 'main'], timeout=20, capture_output=True)
    except Exception:
        pass                                      # offline: the last known origin/main is used
    count = subprocess.run(['git', '-C', HERE, 'rev-list', '--count', 'origin/main'], capture_output=True, text=True).stdout.strip()
    assert count.isdigit(), 'could not count the updates on origin/main'
    want = '1.0.' + count
    # every version ships with its release note: the first entry of NOTES in the page must be for this version
    noted = re.search(r"const NOTES=\[\n\['(\d+\.\d+\.\d+)'", html)
    assert noted and noted.group(1) == want, 'write the release note for %s at the top of NOTES in the page (it starts with %s)' % (want, noted.group(1) if noted else 'nothing')
    if want != app_version:
        old_line, new_line = "const VER='%s';" % app_version, "const VER='%s';" % want
        html = html.replace(old_line, new_line)
        source = open(SRC, encoding='utf-8').read()
        assert source.count(old_line) == 1, 'version line not found once in the page file'
        open(SRC, 'w', encoding='utf-8').write(source.replace(old_line, new_line))
        app_version = want

os.makedirs(OUT, exist_ok=True)
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(html)
for name in ICONS:
    shutil.copyfile(os.path.join(HERE, 'icon', name), os.path.join(OUT, name))

manifest = {
    'name': 'Month Ledger', 'short_name': 'Ledger', 'start_url': './', 'scope': './',
    'display': 'standalone', 'background_color': '#f2f2f7', 'theme_color': '#f2f2f7',
    'icons': [{'src': 'icon-192.png', 'sizes': '192x192', 'type': 'image/png'},
              {'src': 'icon-512.png', 'sizes': '512x512', 'type': 'image/png', 'purpose': 'any maskable'}],
}
open(os.path.join(OUT, 'manifest.webmanifest'), 'w').write(json.dumps(manifest, indent=1))

# the cache name changes with the page, so a new build replaces the old offline copy
files = ['./', 'index.html', 'manifest.webmanifest'] + ICONS
version = hashlib.sha256(html.encode()).hexdigest()[:10]
SW = """const CACHE='ledger-%s';
const FILES=%s;
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  // the page itself: network first so updates arrive, the saved copy when offline
  if(e.request.mode==='navigate'){e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open(CACHE).then(x=>x.put('index.html',c));return r}).catch(()=>caches.match('index.html')));return}
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));
});
""" % (version, json.dumps(files))
open(os.path.join(OUT, 'sw.js'), 'w').write(SW)
print('built', OUT, 'app version', app_version, 'cache', version, 'index', len(html), 'bytes')
