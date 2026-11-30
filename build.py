"""Build the installable Month Ledger web app from the Claude artifact page.

The artifact page (~/.claude/scratch/month-ledger/month-ledger.html) stays the single source.
This script wraps it in a full document with iPhone app tags, a manifest and an offline
service worker, and writes everything to docs/, the folder GitHub Pages serves. Run it again after every page change.
"""
import hashlib, json, os, re, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.expanduser('~/.claude/scratch/month-ledger/month-ledger.html')
OUT = os.path.join(HERE, 'docs')  # GitHub Pages serves this folder
ICONS = ['icon-32.png', 'icon-180.png', 'icon-192.png', 'icon-512.png']

page = open(SRC, encoding='utf-8').read()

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
print('built', OUT, 'version', version, 'index', len(html), 'bytes')
