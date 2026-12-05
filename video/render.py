#!/usr/bin/env python3
"""Deterministic 30fps Canvas2D renderer: every 1080p frame is rasterized in Chromium and streamed to FFmpeg."""
import argparse,base64,json,os,subprocess,time
from pathlib import Path
from playwright.sync_api import sync_playwright
P=Path(__file__).resolve().parent
CHROME='/home/alan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'
parser=argparse.ArgumentParser();parser.add_argument('--captures',default='captures');parser.add_argument('--fallback',default='captures');parser.add_argument('--output',default='solartwin_demo.mp4');parser.add_argument('--samples',action='store_true');parser.add_argument('--start',type=float,default=0);parser.add_argument('--duration',type=float,default=90);parser.add_argument('--batch',type=int,default=12);parser.add_argument('--quality',type=float,default=.95);args=parser.parse_args()
# Prefer fresh captures when present; support a preliminary capture fallback if an app renderer fails.
images={};main={};gs={}
for directory in dict.fromkeys([args.fallback,args.captures]):
    cap=P/directory
    for f in cap.glob('*.jpg'):images[f.stem]=f'{directory}/{f.name}'
    for part,manifest in [('main',main),('gs',gs)]:
        for f in [cap/f'manifest-{part}.json',cap/'manifest-all.json']:
            if f.exists():manifest.update(json.loads(f.read_text()))
(P/'assets.json').write_text(json.dumps({'images':images,'main':main,'gs':gs},indent=2))
print('Capture assets:',len(images),'real frames',flush=True)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=CHROME,headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding'])
    page=browser.new_page(viewport={'width':1920,'height':1080},device_scale_factor=1)
    page.on('pageerror',lambda err:print('Page error:',err,flush=True))
    page.goto('http://127.0.0.1:8765/video/film.html',wait_until='domcontentloaded',timeout=120000)
    page.evaluate('window.ready')
    loaded=page.evaluate('Object.keys(IMG).length')
    assert loaded==len(images),f'Only {loaded}/{len(images)} captures decoded'
    deterministic=page.evaluate("""()=>{let c=document.querySelector('canvas');renderAt(37.83);let a=c.toDataURL('image/jpeg',.92);renderAt(64.21);renderAt(37.83);return a===c.toDataURL('image/jpeg',.92)}""")
    assert deterministic,'Compositor is not deterministic after a different timestamp'
    print('Capture decode and repeated-timestamp determinism: PASS',flush=True)
    if args.samples:
        folder=P/'samples';folder.mkdir(exist_ok=True)
        for t in [3,9,15,22,28,31,34,40,46,50,56,61,63.5,68,76,81,87]:
            page.evaluate('(t)=>renderAt(t)',t);page.screenshot(path=str(folder/f'{t:04g}.jpg'),type='jpeg',quality=94)
        browser.close();raise SystemExit
    start=int(round(args.start*30));total=int(round(args.duration*30));tmp=P/(args.output+'.partial.mp4');target=P/args.output
    ff=['ffmpeg','-y','-hide_banner','-loglevel','warning','-thread_queue_size','64','-f','image2pipe','-framerate','30','-vcodec','mjpeg','-i','pipe:0','-ss',str(args.start),'-i',str(P/'soundtrack.wav'),'-map','0:v:0','-map','1:a:0','-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p','-threads','10','-c:a','aac','-b:a','192k','-ar','48000','-movflags','+faststart','-t',str(args.duration),str(tmp)]
    tic=time.monotonic();proc=subprocess.Popen(ff,stdin=subprocess.PIPE,bufsize=1024*1024)
    try:
        for f in range(start,start+total,args.batch):
            count=min(args.batch,start+total-f)
            frames=page.evaluate('([f,n,q])=>window.renderBatch(f,n,30,q)',[f,count,args.quality])
            if len(frames)!=count:raise RuntimeError('Wrong frame count')
            for frame in frames:proc.stdin.write(base64.b64decode(frame))
            if (f-start)%120<args.batch or f+count==start+total:
                elapsed=time.monotonic()-tic;done=f+count-start;print(f'{done}/{total} frames, {elapsed:.1f}s, {done/elapsed:.1f}fps, ETA {(total-done)*elapsed/done:.0f}s',flush=True)
        proc.stdin.close();result=proc.wait()
        if result:raise RuntimeError(f'ffmpeg returned {result}')
        os.replace(tmp,target);print(f'Exported {target} ({target.stat().st_size:,} bytes)',flush=True)
    finally:
        browser.close()
        if proc.poll() is None:proc.terminate();proc.wait()
