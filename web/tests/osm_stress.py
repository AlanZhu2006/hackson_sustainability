"""Performance/visual test using cached OSM geometry with SYNTHETIC energy values.
This is only a browser route fixture, never an engine output."""
from pathlib import Path
from urllib.parse import urlparse
import math,json,re,random
from playwright.sync_api import sync_playwright
from contract_fixture import city,png
root=Path(__file__).resolve().parents[2]
raw=json.loads((root/'engine/cache/osm_nyc.json').read_text())
lon,lat=-73.9840,40.7540
mx=111320*math.cos(math.radians(lat));my=110540
bbox=[lon-850/mx,lat-850/my,lon+850/mx,lat+850/my]
rng=random.Random(17)
features=[]
for el in raw['elements']:
    tags=el.get('tags',{})
    if tags.get('building') in (None,'no'):continue
    if el['type']=='way':rings=[el.get('geometry',[])]
    elif el['type']=='relation':rings=[m['geometry'] for m in el.get('members',[]) if m.get('role')=='outer' and 'geometry' in m]
    else:continue
    for r in rings:
        if len(r)<4:continue
        coords=[[p['lon'],p['lat']] for p in r]
        x=sum(p[0] for p in coords)/len(coords);y=sum(p[1] for p in coords)/len(coords)
        if not (bbox[0]<=x<=bbox[2] and bbox[1]<=y<=bbox[3]):continue
        xy=[((xx-lon)*mx,(yy-lat)*my) for xx,yy in coords]
        area=abs(sum(xx*yy2-xx2*yy for (xx,yy),(xx2,yy2) in zip(xy,xy[1:]+xy[:1])))/2
        if area<40:continue
        def number(s):
            m=re.match(r'\s*([0-9]+(?:\.[0-9]+)?)',str(s))
            return float(m.group(1)) if m else None
        h=number(tags.get('height')) or (number(tags.get('building:levels')) or 4)*3.3+1.5
        h=max(3,min(550,h))
        yld=1350*(1-min(.85,.05+(1-min(1,h/130))*.55*rng.random()+rng.random()*.1))
        usable=area*.6;kwp=usable*.21;pv=yld*kwp*.8;cost=kwp*1500
        props={'id':str(el['type'])[0]+str(el['id']),'name':tags.get('name',''),'h':h,'area_m2':area,'usable_m2':usable,
               'yield_kwh_m2':yld,'shade_loss':1-yld/1350,'pv_kwp':kwp,'pv_kwh':pv,'capex_usd':cost,'payback_yr':cost/(pv*.2),'co2_t':pv*.4/1000}
        features.append({'type':'Feature','geometry':{'type':'Polygon','coordinates':[coords]},'properties':props})
features.sort(key=lambda f:f['properties']['payback_yr'])
for idx,f in enumerate(features):f['properties']['rank']=idx+1
p=[f['properties'] for f in features]
totals={'n_buildings':len(features),'roof_area_m2':sum(v['area_m2'] for v in p),'usable_area_m2':sum(v['usable_m2'] for v in p),'pv_kwp':sum(v['pv_kwp'] for v in p),'annual_mwh':sum(v['pv_kwh'] for v in p)/1000,'homes_powered':sum(v['pv_kwh'] for v in p)/10000,'co2_t':sum(v['co2_t'] for v in p),'capex_usd':sum(v['capex_usd'] for v in p),'avg_shade_loss':sum(v['shade_loss']*v['area_m2'] for v in p)/sum(v['area_m2'] for v in p),'unshaded_mwh':sum(v['pv_kwp']*1350*.8 for v in p)/1000}
info,meta,_=city('nyc','New York · OSM geometry test','USA',lon,lat,-5)
meta.update({'name':info['name'],'zoom':15.3,'pitch':55,'bearing':-29,'bbox':bbox,'irr_png':None,'irr_bounds':bbox,'totals':totals,
             'monthly_mwh':[totals['annual_mwh']/12]*12,'engine':None})
files={'cities.json':json.dumps([info]),'nyc_meta.json':json.dumps(meta),'nyc_buildings.geojson':json.dumps({'type':'FeatureCollection','features':features})}
listing='<title>Directory listing for /data/</title>'+''.join(f'<a href="{name}">{name}</a>' for name in files)
print('Stress fixture',len(features),'polygons,',len(files['nyc_buildings.geojson']),'bytes',flush=True)
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=str(Path.home()/'.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),headless=True,args=['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'])
    page=b.new_page(viewport={'width':1440,'height':900})
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('console',lambda m: errors.append((m.type,m.text)) if m.type in ['error','warning'] else None)
    def serve(route):
        path=urlparse(route.request.url).path.rsplit('/data/',1)[-1]
        if not path:route.fulfill(status=200,content_type='text/html',body=listing)
        elif path in files:route.fulfill(status=200,content_type='application/json',body=files[path])
        else:route.fulfill(status=404,body='Missing test fixture')
    page.route('**/data/**',serve)
    page.goto('http://localhost:8765/web/',wait_until='domcontentloaded',timeout=30000)
    page.locator('#globe-explore').click()
    page.wait_for_function('SolarTwin.snapshot().ready && SolarGlobe.snapshot().mode==="city"',timeout=90000)
    page.wait_for_timeout(4500)
    print('State',json.dumps(page.evaluate('SolarTwin.snapshot()')),flush=True)
    page.screenshot(path='tests/osm-stress.png',timeout=40000)
    page.locator('#step-plan').click()
    page.locator('#budget').evaluate("(el)=>{el.value=el.max;el.dispatchEvent(new Event('input',{bubbles:true}))}")
    page.wait_for_timeout(1500)
    print('Full selected',page.evaluate('SolarTwin.snapshot().selected'),flush=True)
    page.locator('#budget').evaluate("(el)=>{el.value=el.max*.055;el.dispatchEvent(new Event('input',{bubbles:true}))}")
    page.wait_for_timeout(1200)
    for x,y in [(745,420),(690,370),(820,460),(920,340),(675,490),(850,540),(950,530),(840,320)]:
        page.mouse.move(x,y)
        page.wait_for_timeout(500)
        if page.locator('#tooltip').is_visible():
            print('Picking',page.locator('#tooltip > strong').inner_text(),flush=True)
            break
    print('Errors',errors,flush=True)
    assert not errors
    b.close()
