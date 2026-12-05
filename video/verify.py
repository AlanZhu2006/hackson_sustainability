#!/usr/bin/env python3
import json, subprocess, hashlib
from pathlib import Path
P=Path(__file__).resolve().parent
f=P/'solartwin_demo.mp4'
info=json.loads(subprocess.check_output(['ffprobe','-v','error','-count_frames','-show_streams','-show_format','-of','json',str(f)]))
v=next(s for s in info['streams'] if s['codec_type']=='video');a=next(s for s in info['streams'] if s['codec_type']=='audio')
assert (v['width'],v['height'],v['codec_name'],v['pix_fmt'],v['r_frame_rate'])==(1920,1080,'h264','yuv420p','30/1'),v
assert int(v['nb_read_frames'])==2700,v
assert a['codec_name']=='aac' and a['sample_rate']=='48000',a
assert abs(float(info['format']['duration'])-90)<.05,info['format']
raw=f.read_bytes();assert 0<raw.find(b'moov')<raw.find(b'mdat'), 'MP4 not faststart'
preview=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration,size','-of','json',str(P/'preview.mp4')]))
assert abs(float(preview['format']['duration'])-6)<.05,preview
poster=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_entries','stream=width,height,codec_name','-of','json',str(P/'poster.jpg')]))
assert (poster['streams'][0]['width'],poster['streams'][0]['height'])==(1920,1080),poster
loud=subprocess.run(['ffmpeg','-hide_banner','-nostats','-i',str(f),'-vn','-af','loudnorm=I=-16:LRA=9:TP=-1.5:print_format=json','-f','null','-'],capture_output=True,text=True,check=True).stderr
loudness=json.loads(loud[loud.rfind('{'):loud.rfind('}')+1]);assert -18<float(loudness['input_i'])<-14,loudness
info['audio_loudness_lufs']=float(loudness['input_i']);info['audio_true_peak_dbtp']=float(loudness['input_tp']);info['sha256']=hashlib.sha256(raw).hexdigest();info['verified_frames']=2700;info['faststart']=True;info['preview']=preview['format'];info['poster']=poster['streams'][0]
(P/'verification.json').write_text(json.dumps(info,indent=2));print('PASS',info['format']['duration'],info['format']['size'],info['sha256'])
