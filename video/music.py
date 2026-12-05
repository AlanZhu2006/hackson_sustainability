#!/usr/bin/env python3
"""Original stereo ambient score. Additive synthesis, no samples or licensed music."""
import numpy as np, wave, subprocess
from pathlib import Path
P=Path(__file__).resolve().parent
SR=48000; DUR=90; N=SR*DUR
rng=np.random.default_rng(91823)
stereo=np.zeros((N,2),dtype=np.float32)
# Slowly overlapping extended chords, warm and restrained, changing at visual beats.
chords=[(0,[45,52,55,59,64]),(6,[41,48,52,55,60]),(14,[43,50,55,59,62]),(26,[40,47,52,55,59]),(36,[45,52,57,59,64]),(48,[41,48,53,57,60]),(56,[43,50,55,57,62]),(64,[45,52,55,59,64]),(74,[48,55,59,62,67]),(84,[45,52,57,60,64])]
def hz(m):return 440*2**((m-69)/12)
def mix(at,dur,signal,pan=0):
    i=int(at*SR); n=min(len(signal),N-i)
    if n<1:return
    stereo[i:i+n,0]+=signal[:n]*np.sqrt((1-pan)*.5)
    stereo[i:i+n,1]+=signal[:n]*np.sqrt((1+pan)*.5)
for k,(at,notes) in enumerate(chords):
    target=chords[k+1][0] if k+1<len(chords) else 90
    d=min(DUR-at,target-at+3.3); t=np.arange(int(SR*d),dtype=np.float64)/SR
    env=np.minimum(1,t/2.1)**1.4*np.minimum(1,(d-t)/3.2)**1.3
    for j,m in enumerate(notes):
        f=hz(m); ph=rng.uniform(0,2*np.pi); vibrato=.11*np.sin(2*np.pi*(.12+.017*j)*t+ph)
        y=(np.sin(2*np.pi*f*t+ph+vibrato)+.24*np.sin(2*np.pi*f*2*t+ph*.7)+.07*np.sin(2*np.pi*f*3*t+ph))
        y+=.30*np.sin(2*np.pi*f*1.0018*t+ph*.3)
        amp=(.055 if j==0 else .037)*(0.86+.14*np.sin(2*np.pi*.09*t+j))
        mix(at,d,(y*env*amp).astype(np.float32),[-.16,-.55,.50,-.29,.31][j])
    if at>0:
        # Soft sub pulse and felt-like upper partial mark each narrative transition.
        t=np.arange(int(SR*2.7))/SR
        pulse=(1-np.exp(-t*11))*np.exp(-t*2.1)*np.sin(2*np.pi*(hz(notes[0])/2)*t)
        mix(at,2.7,pulse*.083,0)
        t=np.arange(int(SR*4.4))/SR
        for j,m in enumerate(notes[-2:]):
            y=np.sin(2*np.pi*hz(m+12)*t)+.20*np.sin(2*np.pi*hz(m+12)*2.01*t)
            mix(at+.3+j*.55,4.4,y*(1-np.exp(-t*3.5))*np.exp(-t*1.4)*.018,(-1)**j*.55)
# A restrained spacious tail, stereo cross-feedback without convolution.
for delay,gain in [(.173,.09),(.311,.068),(.487,.041),(.731,.026)]:
    i=int(delay*SR);stereo[i:,0]+=stereo[:-i,1]*gain;stereo[i:,1]+=stereo[:-i,0]*gain
fadein=np.sin(np.linspace(0,np.pi/2,SR*3))**2;fadeout=np.sin(np.linspace(np.pi/2,0,SR*4))**2
stereo[:len(fadein)]*=fadein[:,None];stereo[-len(fadeout):]*=fadeout[:,None]
stereo*=.86/max(np.abs(stereo).max(),.01)
raw=P/'score_raw.wav'; target=P/'soundtrack.wav'
with wave.open(str(raw),'wb') as w:
    w.setnchannels(2);w.setsampwidth(2);w.setframerate(SR);w.writeframes((stereo*32767).astype('<i2').tobytes())
subprocess.run(['ffmpeg','-y','-hide_banner','-loglevel','warning','-i',str(raw),'-af','loudnorm=I=-16:LRA=9:TP=-1.5','-ar','48000','-c:a','pcm_s24le',str(target)],check=True)
print(target)
