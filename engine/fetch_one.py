import sys, math, solartwin as s
cid=sys.argv[1]; c=s.CITIES[cid]; mx=111320*math.cos(math.radians(c['lat'])); my=110540.0; h=c['half']+300
bb=[c['lon']-h/mx,c['lat']-h/my,c['lon']+h/mx,c['lat']+h/my]
try:
    d=s.fetch_osm(cid,bb); s.fetch_weather(cid,c['lat'],c['lon']); print(cid,'OK',len(d['elements']),flush=True)
except Exception as e: print(cid,'FAIL',e,flush=True)
