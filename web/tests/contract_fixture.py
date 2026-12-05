"""In-browser API fixture. It serves schema-compatible test data without writing data/."""
import json
import math
import struct
import zlib
from urllib.parse import urlparse


def png(width=64,height=64):
    def chunk(kind,data):
        return struct.pack(">I",len(data))+kind+data+struct.pack(">I",zlib.crc32(kind+data)&0xffffffff)
    pixels=bytes([0])+b"".join(bytes((255,170,60,220)) if 8<x<56 else bytes(4) for x in range(width))
    return b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",width,height,8,6,0,0,0))+chunk(b"IDAT",zlib.compress(pixels*height))+chunk(b"IEND",b"")


def city(cid,name,country,lon,lat,tz):
    a={"panel_eff":.21,"usable_frac":.6,"perf_ratio":.8,"capex_per_kwp":1500,
       "elec_price":.2,"grid_co2_kg_kwh":.4,"home_kwh":10000}
    features=[]
    for i in range(30):
        x=lon+(i%6-2.5)*.001
        y=lat+(i//6-2)*.001
        ring=[[x,y],[x+.0006,y],[x+.0006,y+.0005],[x,y+.0005],[x,y]]
        area=1800+i*8
        usable=area*.6
        irradiance=1400-i*23
        kwp=usable*.21
        kwh=irradiance*kwp*.8
        capex=kwp*1500
        p={"id":100+i,"name":"Fixture roof "+str(i+1),"h":20+i*6,"area_m2":area,
           "usable_m2":usable,"yield_kwh_m2":irradiance,"shade_loss":1-irradiance/1500,
           "pv_kwp":kwp,"pv_kwh":kwh,"capex_usd":capex,"payback_yr":capex/kwh/.2,
           "co2_t":kwh*.4/1000,"rank":i+1}
        features.append({"type":"Feature","geometry":{"type":"Polygon","coordinates":[ring]},"properties":p})
    # Exercise MultiPolygon normalization without changing the per-roof metrics.
    first=features[0]["geometry"]
    ring=first["coordinates"][0]
    features[0]["geometry"]={"type":"MultiPolygon","coordinates":[[ring],[[[p[0]+.00065,p[1]] for p in ring]]]}
    props=[f["properties"] for f in features]
    total={"n_buildings":len(props),"roof_area_m2":sum(x["area_m2"] for x in props),
           "usable_area_m2":sum(x["usable_m2"] for x in props),"pv_kwp":sum(x["pv_kwp"] for x in props),
           "annual_mwh":sum(x["pv_kwh"] for x in props)/1000,"homes_powered":sum(x["pv_kwh"] for x in props)/10000,
           "co2_t":sum(x["co2_t"] for x in props),"capex_usd":sum(x["capex_usd"] for x in props),
           "avg_shade_loss":sum(x["shade_loss"] for x in props)/len(props),
           "unshaded_mwh":sum(x["pv_kwp"] for x in props)*1500*.8/1000}
    bbox=[lon-.004,lat-.004,lon+.004,lat+.004]
    weights=[.055,.06,.08,.09,.11,.115,.12,.11,.085,.075,.055,.045]
    meta={"id":cid,"name":name,"center":[lon,lat],"zoom":15.6,"pitch":55,"bearing":-25,
          "bbox":bbox,"lat":lat,"lon":lon,"tz_offset_h":tz,"totals":total,
          "monthly_mwh":[total["annual_mwh"]*w/sum(weights) for w in weights],
          "ghi_kwh_m2_year":1500,"irr_png":cid+"_irr.png","irr_bounds":bbox,"assumptions":a,
          "engine":{"res_m":1,"hours":8760,"gpu":"Test fixture","ray_samples":123456}}
    return {"id":cid,"name":name,"country":country},meta,{"type":"FeatureCollection","features":features}


def install_fixture(page):
    records=[city("nyc","Fixture · New York","USA",-73.985,40.754,-5),
             city("tokyo","Fixture · Tokyo","Japan",139.693,35.690,9)]
    files={"cities.json":("application/json",json.dumps([x[0] for x in records]))}
    for info,meta,geo in records:
        cid=info["id"]
        files[cid+"_meta.json"]=("application/json",json.dumps(meta))
        files[cid+"_buildings.geojson"]=("application/geo+json",json.dumps(geo))
        files[cid+"_irr.png"]=("image/png",png())
    files[""]=("text/html","<title>Directory listing for /data/</title>"+''.join('<a href="'+name+'">'+name+'</a>' for name in files))
    def handle(route):
        path=urlparse(route.request.url).path.rsplit("/data/",1)[-1]
        if path in files:
            kind,body=files[path]
            route.fulfill(status=200,content_type=kind,body=body)
        else:
            route.fulfill(status=404,body="Fixture missing")
    page.route("**/data/**",handle)
