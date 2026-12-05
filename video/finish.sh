#!/usr/bin/env bash
set -euo pipefail
cd /home/alan/solartwin/video
ffmpeg -y -hide_banner -loglevel error -ss 87 -i solartwin_demo.mp4 -frames:v 1 -q:v 2 poster.jpg
# Four 1.5 s highlights: actual city, verified yield gap, Gaussian solar analysis, and brand.
# The preview uses one continuous six-second excerpt from the original score.
ffmpeg -y -hide_banner -loglevel error -i solartwin_demo.mp4 -ss 36 -i soundtrack.wav \
  -filter_complex '[0:v]trim=start=17.5:end=19,setpts=PTS-STARTPTS[v0];[0:v]trim=start=33.5:end=35,setpts=PTS-STARTPTS[v1];[0:v]trim=start=55.5:end=57,setpts=PTS-STARTPTS[v2];[0:v]trim=start=86:end=87.5,setpts=PTS-STARTPTS[v3];[v0][v1][v2][v3]concat=n=4:v=1:a=0[v];[1:a]atrim=duration=6,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.25,afade=t=out:st=5.55:d=0.45[a]' \
  -map '[v]' -map '[a]' -t 6 -c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -ar 48000 -movflags +faststart preview.mp4
ffmpeg -y -hide_banner -loglevel error -i solartwin_demo.mp4 -vf "select='eq(n,90)+eq(n,270)+eq(n,450)+eq(n,660)+eq(n,840)+eq(n,930)+eq(n,1020)+eq(n,1200)+eq(n,1380)+eq(n,1500)+eq(n,1680)+eq(n,1830)+eq(n,1905)+eq(n,2040)+eq(n,2430)+eq(n,2610)',scale=480:270,tile=4x4" -frames:v 1 -q:v 3 qa_contact.jpg
python3 verify.py
