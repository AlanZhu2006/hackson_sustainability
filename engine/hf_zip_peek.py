import io, sys, zipfile, requests
class HttpFile(io.RawIOBase):
    def __init__(s, url):
        s.url = url; r = requests.head(url, allow_redirects=True, timeout=30); s.url = r.url; s.size = int(r.headers['Content-Length']); s.pos = 0
    def seekable(s): return True
    def readable(s): return True
    def tell(s): return s.pos
    def seek(s, off, wh=0):
        s.pos = off if wh == 0 else (s.pos + off if wh == 1 else s.size + off); return s.pos
    def read(s, n=-1):
        if n < 0: n = s.size - s.pos
        if n == 0: return b''
        r = requests.get(s.url, headers={'Range': f'bytes={s.pos}-{s.pos+n-1}'}, timeout=60); s.pos += len(r.content); return r.content
for repo, f in [a.split(':') for a in sys.argv[1:]]:
    z = zipfile.ZipFile(HttpFile(f'https://huggingface.co/{repo}/resolve/main/{f}'))
    print('==', repo, f)
    for i in z.infolist():
        if i.file_size > 1e6 or i.filename.endswith(('.yaml', '.json', '.txt', '.cfg')): print(f'{i.file_size/1e6:9.1f} MB {i.filename}')
