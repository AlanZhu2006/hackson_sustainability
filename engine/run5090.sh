#!/bin/bash
# usage: run5090.sh city1 city2 ...  (sync cache -> run on 5090 GPU -> pull data back)
set -e
cd /home/alan/solartwin
tar cf - engine/solartwin.py engine/cache | timeout 120 sudo -n -u asus ssh -o BatchMode=yes 5090 'cd ~/workspace/solartwin && tar xf -'
timeout 300 sudo -n -u asus ssh -o BatchMode=yes 5090 "cd ~/workspace/solartwin/engine && env ST_DEV=cuda ST_RES=1.0 ST_NAZ=96 ~/workspace/nav-evt-train21771-sde-K0-20261109/.venv-model/bin/python -u solartwin.py $* 2>&1 | grep -E 'done|Error|Trace' | cut -c1-100"
timeout 180 sudo -n -u asus ssh -o BatchMode=yes 5090 'cd ~/workspace/solartwin && tar cf - data' > /tmp/claude-1001/st_d.tar 2>/dev/null || timeout 180 sudo -n -u asus ssh -o BatchMode=yes 5090 'cd ~/workspace/solartwin && tar cf - data' > .d.tar
f=/tmp/claude-1001/st_d.tar; [ -s .d.tar ] && f=.d.tar
rm -rf .d2 && mkdir .d2 && tar xf $f -C .d2 && for c in "$@"; do cp .d2/data/${c}_* data/; done && cp .d2/data/cities.json data/ && rm -rf .d2 $f
