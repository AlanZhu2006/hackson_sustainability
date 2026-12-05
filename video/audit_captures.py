#!/usr/bin/env python3
"""Validate real capture state and report source values used by the film."""
import json,glob,hashlib,datetime,statistics,argparse
from pathlib import Path
P=Path(__file__).resolve().parent;ROOT=P.parent
arg=argparse.ArgumentParser();arg.add_argument('--captures',default='captures-final');a=arg.parse_args();cap=P/a.captures
main=json.loads((cap/'manifest-main.json').read_text());gs=json.loads((cap/'manifest-gs.json').read_text())
shadows=[]
for h in range(7,19):
    n='clean_shadow_'+str(h).zfill(2);m=main[n]
    assert m['city']=='nyc' and not m['mock'] and m['ready'] and m['minute']==60*h and (cap/(n+'.jpg')).is_file(),(n,m)
    shadows.append({'hour':h,'elevation':m['sun']['elevation'],'azimuth':m['sun']['azimuth']})
plans=[]
for i in range(4):
    n=f'plan_{i:02}';m=main[n];assert m['state']['beat']==3 and m['state']['city']=='nyc' and not m['state']['mock']
    plans.append({'budget':m['state']['budget'],'total':m['state']['plan'],'ui':m['ui']})
assert all(a['budget']<b['budget'] for a,b in zip(plans,plans[1:])),plans
cities=[k.removeprefix('clean_city_') for k in main if k.startswith('clean_city_')]
assert len(cities)>=6 and all(main['clean_city_'+i]['city']==i and not main['clean_city_'+i]['mock'] for i in cities)
photo=[k for k in gs if k.startswith('gs_photo_')];live=[k for k in gs if k.startswith('gs_live_')]
assert len(photo)>=3 and 'gs_solar_00' in gs and len(live)>=3
for k in live:
    m=gs[k];assert m['view']=='live' and m['livePending']=='false' and m['colorRevision']==m['renderedRevision'] and int(m['hour'])==int(k[-2:]),(k,m)
if 'gs_energy_13' in gs:
    m=gs['gs_energy_13'];assert m['rendering']=='energy' and int(m['hour'])==13 and m['renderedRevision']==m['colorRevision'],m
meta=[json.loads(f.read_text()) for f in (ROOT/'data').glob('*_meta.json')];nyc=next(x for x in meta if x['id']=='nyc')
source_files=['web/index.html','web/app.js','web/globe.js','web/style.css','web/gaussian/index.html','web/gaussian/app.js','web/gaussian/style.css','data/nyc_meta.json','data/cities.json','data/gs/sciart_meta.json']
report={'checked_at':datetime.datetime.now().astimezone().isoformat(),'capture_dir':a.captures,'cap_shadows':shadows,'plan':plans,'cities_captured':cities,'gaussian_photo_states':photo,'gaussian_live_states':live,'gaussian_energy_mode':'gs_energy_13' in gs,'source_scale':{'districts':len(meta),'shadow_rays':sum(m['engine']['ray_samples'] for m in meta),'mean_runtime_s':statistics.mean(m['engine']['runtime_s'] for m in meta)},'nyc':{'unshaded_gwh':nyc['totals']['unshaded_mwh']/1000,'shadow_aware_gwh':nyc['totals']['annual_mwh']/1000,'loss':1-nyc['totals']['annual_mwh']/nyc['totals']['unshaded_mwh']},'source_sha256':{f:hashlib.sha256((ROOT/f).read_bytes()).hexdigest() for f in source_files}}
(P/'capture_audit.json').write_text(json.dumps(report,indent=2));print('PASS:',len(shadows),'shadow states,',len(plans),'budget states,',len(cities),'districts,',len(photo),'Gaussian photo states,',len(live),'Gaussian live states')
