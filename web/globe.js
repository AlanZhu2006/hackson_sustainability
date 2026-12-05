/* SolarTwin Global Atlas • locally-vendored Globe.gl renderer.
   World GHI is an unshaded annual weather resource, not rooftop PV output. */
(() => {
  'use strict';
  const LOCAL_DEV=/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const timeoutSignal=ms=>{
    if(typeof AbortSignal.timeout==='function')return AbortSignal.timeout(ms);
    const controller=new AbortController();setTimeout(()=>controller.abort(),ms);return controller.signal;
  };
  const $ = id => document.getElementById(id);
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = n => Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
  const palette = [[50,34,105],[110,37,140],[181,44,131],[237,96,79],[255,180,82],[255,243,164]];
  const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
  const resourceColor = (value, alpha=1) => {
    const t=clamp((value-800)/1400,0,1)*5, i=Math.min(4,Math.floor(t)), f=t-i;
    const rgb=palette[i].map((v,j)=>Math.round(v+(palette[i+1][j]-v)*f));
    return alpha===1 ? 'rgb('+rgb.join(',')+')' : 'rgba('+rgb.join(',')+','+alpha+')';
  };
  // Only used until world.json is published. Approximate, illustrative numbers,
  // explicitly marked PREVIEW in the UI. Never used for city rooftop calculations.
  const preview = [
    ['New York','USA',40.713,-74.006,1450,'nyc'],['Tokyo','Japan',35.676,139.65,1360,'tokyo'],
    ['Barcelona','Spain',41.39,2.17,1740,'barcelona'],['Los Angeles','USA',34.05,-118.24,2050],
    ['San Francisco','USA',37.77,-122.42,1810],['Mexico City','Mexico',19.43,-99.13,2110],
    ['Phoenix','USA',33.45,-112.07,2260],['Toronto','Canada',43.65,-79.38,1300],
    ['Miami','USA',25.76,-80.19,1820],['São Paulo','Brazil',-23.55,-46.63,1700],
    ['Santiago','Chile',-33.45,-70.67,2050],['Lima','Peru',-12.05,-77.04,1590],
    ['Buenos Aires','Argentina',-34.60,-58.38,1640],['London','UK',51.51,-.13,1050],
    ['Paris','France',48.86,2.35,1160],['Lisbon','Portugal',38.72,-9.14,1870],
    ['Athens','Greece',37.98,23.73,1780],['Cairo','Egypt',30.04,31.24,2210],
    ['Cape Town','South Africa',-33.92,18.42,1970],['Nairobi','Kenya',-1.29,36.82,2010],
    ['Dubai','UAE',25.20,55.27,2150],['Mumbai','India',19.08,72.88,1910],
    ['Singapore','Singapore',1.35,103.82,1610],['Bangkok','Thailand',13.76,100.50,1750],
    ['Seoul','South Korea',37.57,126.98,1400],['Sydney','Australia',-33.87,151.21,1840],
    ['Perth','Australia',-31.95,115.86,2080],['Beijing','China',39.90,116.41,1530]
  ].map(([name,country,lat,lon,ghi_kwh_m2,twin=null])=>({name,country,lat,lon,ghi_kwh_m2,pv_kwh_kwp:ghi_kwh_m2*.8,twin}));
  const nycFallback=preview[0];
  const S={globe:null,cities:preview.slice(),published:new Set(),real:false,selected:null,filter:'all',rotating:!matchMedia('(prefers-reduced-motion: reduce)').matches,mode:'globe',flight:0,refreshing:false,selectionSerial:0,dataRendered:false,insightVersion:0,manifest:[]};
  const home={lat:24,lng:-51,altitude:1.64};
  const homeView=()=>({...home,altitude:matchMedia('(max-width:820px)').matches?3.25:home.altitude});
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const openable=d=>d.twin && (S.published.has(d.twin)||d.twin==='nyc');
  const height=d=>clamp(d.ghi_kwh_m2/2200,.2,1.25)*.17;
  const canonical=d=>S.cities.find(c=>c.name===d.name&&c.country===d.country)||d;
  const cityLabel=raw=>{const d=canonical(raw);return '<div class="globe-tip"><strong>'+esc(d.name)+' · '+esc(d.country)+'</strong><span>Solar resource <b>'+fmt(d.ghi_kwh_m2)+'</b> kWh/m²/yr</span><span>PV estimate <b>'+fmt(d.pv_kwh_kwp)+'</b> kWh/kWp</span>'+(d.twin?'<span style="color:#ffd391">'+(openable(d)?'DIGITAL TWIN ▸':'DIGITAL TWIN · PUBLISHING')+'</span>':'')+(!S.real?'<span>Illustrative preview</span>':'')+'</div>';};
  function marker(d) {
    if(d.base){
      const ring=document.createElement('button');
      ring.type='button';ring.className='globe-base-ring';
      ring.setAttribute('aria-label','Explore '+d.name+' twin');ring.title=d.name+' · Digital twin';
      ring.addEventListener('click',e=>{e.stopPropagation();selectCity(d);});
      ring.addEventListener('pointerdown',e=>e.stopPropagation());
      return ring;
    }
    const el=document.createElement('div');
    el.className='globe-beacon';
    el.style.setProperty('--beacon-color',resourceColor(d.ghi_kwh_m2));
    const glow=document.createElement('span');
    glow.className='beacon-glow';
    el.append(glow);
    if(d.showLabel){
      const button=document.createElement('button');
      button.type='button';button.className='globe-marker'+(d.twin==='barcelona'?' marker-left':'');
      button.dataset.twin=d.twin;
      button.innerHTML='<strong>'+esc(d.name)+'</strong><small>DIGITAL TWIN ▸</small>';
      button.title=openable(d)?'Explore '+d.name:'Digital twin data publishing';
      button.addEventListener('click',e=>{e.stopPropagation();selectCity(d);});
      button.addEventListener('pointerdown',e=>e.stopPropagation());
      el.append(button);
    }
    return el;
  }
  // Light the day side and blend NASA night lights across a soft solar
  // terminator. Reuse the bundled Three.js texture/vector constructors.
  function installLiveSun(globe){
    const mat=globe.globeMaterial();
    if(!mat.map)return;
    const direct=globe.lights().find(light=>light.isDirectionalLight);
    if(!direct)return;
    const direction=direct.position.clone().normalize();
    function update(){
      const now=new Date(),year=now.getUTCFullYear();
      const day=Math.floor((Date.UTC(year,now.getUTCMonth(),now.getUTCDate())-Date.UTC(year,0,1))/86400000)+1;
      const mins=now.getUTCHours()*60+now.getUTCMinutes()+now.getUTCSeconds()/60;
      const {declination,equation}=SolarTwin.solarPosition(day,mins,0,0,0);
      const subsolar=globe.getCoords(declination*180/Math.PI,180-(mins+equation)/4);
      direction.set(subsolar.x,subsolar.y,subsolar.z).normalize();
      direct.position.copy(direction).multiplyScalar(250);
    }
    const image=new Image();
    image.onload=()=>{
      const night=new mat.map.constructor(image);
      night.colorSpace=mat.map.colorSpace;
      night.needsUpdate=true;
      update();
      mat.onBeforeCompile=shader=>{
        shader.uniforms.solarNightMap={value:night};
        shader.uniforms.solarDirection={value:direction};
        shader.vertexShader='varying vec3 solarNormal;\n'+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <beginnormal_vertex>','#include <beginnormal_vertex>\n solarNormal = normalize(mat3(modelMatrix) * normal);');
        shader.fragmentShader='uniform sampler2D solarNightMap;\n uniform vec3 solarDirection;\n varying vec3 solarNormal;\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
          float solarCos = dot(normalize(solarNormal),normalize(solarDirection));
          float solarDay = smoothstep(-0.16,0.16,solarCos);
          vec3 solarNight = texture2D(solarNightMap,vMapUv).rgb;
          outgoingLight = mix(outgoingLight * .23 + solarNight * 1.1, outgoingLight, solarDay);
          #include <opaque_fragment>`);
      };
      mat.needsUpdate=true;
      $('globe-sun-label').hidden=false;
      setInterval(update,60000);
    };
    image.src='vendor/img/earth-night.jpg';
  }
  function rotate(value=S.rotating) {
    S.rotating=value;
    if(S.globe)S.globe.controls().autoRotate=value&&S.mode==='globe';
    const b=$('globe-rotate');
    b.innerHTML='<svg class="icon"><use href="#i-'+(value?'pause':'play')+'"/></svg>';
    b.title=value?'Pause globe rotation':'Resume globe rotation';
    b.setAttribute('aria-label',b.title);
  }
  function resizeGlobe(){
    const stage=$('earth-stage');
    if(S.globe)S.globe.width(stage.clientWidth).height(stage.clientHeight);
  }
  function nearest(lat,lng,twinsOnly=false){
    const R=Math.PI/180;
    let result=null,best=5*R;
    for(const d of S.cities){
      if(twinsOnly&&!d.twin)continue;
      const delta=2*Math.asin(Math.min(1,Math.sqrt(Math.sin((lat-d.lat)*R/2)**2+Math.cos(lat*R)*Math.cos(d.lat*R)*Math.sin((lng-d.lon)*R/2)**2)));
      if(delta<best){best=delta;result=d;}
    }
    return result;
  }
  function renderGlobeData(){
    if(!S.globe)return;
    const twins=S.cities.filter(d=>d.twin);
    // Only three persistent labels; all twins retain clickable rings and
    // every 3D city point retains its detailed hover tooltip.
    const labeled=new Set(twins.filter(openable).sort((a,b)=>b.ghi_kwh_m2-a.ghi_kwh_m2).slice(0,3).map(d=>d.twin));
    // Three-globe attaches a mutable __threeObj reference to input records.
    // Separate per-layer copies preserve the canonical JSON and prevent old
    // preview geometry from leaking into the real-world view.
    const copies=rows=>rows.map(d=>({...d}));
    S.globe.pointsData(copies(S.cities)).hexBinPointsData(copies(S.cities))
      .ringsData(copies(twins)).htmlElementsData([...S.cities.map(d=>({...d,showLabel:labeled.has(d.twin)})),...twins.map(d=>({...d,base:true}))]);
    const arcTwins=twins.filter(d=>labeled.has(d.twin));
    S.globe.arcsData(arcTwins.length>1?arcTwins.map((d,i)=>({from:d,to:arcTwins[(i+1)%arcTwins.length]})):[]);
    S.dataRendered=true;
  }
  function setupGlobe(){
    if(!window.Globe)throw new Error('Globe library is unavailable');
    const stage=$('earth-stage');
    const globe=Globe({animateIn:false,rendererConfig:{antialias:true,alpha:true}})(stage)
      .width(stage.clientWidth).height(stage.clientHeight)
      .backgroundColor('rgba(0,0,0,0)')
      .globeImageUrl('vendor/img/earth-blue-marble.jpg')
      .bumpImageUrl('vendor/img/earth-topology.png')
      .showAtmosphere(true).atmosphereColor('#f8c576').atmosphereAltitude(.17)
      .pointLat('lat').pointLng('lon')
      .pointAltitude(height).pointRadius(d=>d.twin ? .55 : .30)
      .pointColor(d=>resourceColor(d.ghi_kwh_m2)).pointResolution(12)
      .pointLabel(cityLabel).pointsTransitionDuration(600)
      .onPointClick(d=>selectCity(d))
      .onPointHover(d=>{stage.style.cursor=d?'pointer':'grab';})
      .hexBinPointLat('lat').hexBinPointLng('lon').hexBinResolution(3)
      .hexBinPointWeight(d=>d.ghi_kwh_m2).hexAltitude(.0015).hexMargin(.02)
      .hexTopColor(h=>resourceColor(h.sumWeight/h.points.length,.34))
      .hexSideColor(h=>resourceColor(h.sumWeight/h.points.length,.16))
      .hexLabel(h=>cityLabel(h.points[0])).onHexClick((h,e,coords)=>selectCity(coords?nearest(coords.lat,coords.lng)||h.points[0]:h.points[0]))
      .ringLat('lat').ringLng('lon').ringColor(()=>t=>'rgba(255,207,128,'+((1-t)*.95)+')')
      .ringAltitude(.008).ringMaxRadius(5).ringPropagationSpeed(2.3).ringRepeatPeriod(1050)
      .htmlLat('lat').htmlLng('lon').htmlAltitude(d=>d.base ? .01 : height(d)+.003).htmlElement(marker)
      .arcStartLat(d=>d.from.lat).arcStartLng(d=>d.from.lon).arcEndLat(d=>d.to.lat).arcEndLng(d=>d.to.lon)
      .arcColor(()=>['#f5bf6a30','#ffdf8a70','#f5bf6a30']).arcAltitudeAutoScale(.25)
      .arcDashLength(.22).arcDashGap(.9).arcDashAnimateTime(6500).arcsTransitionDuration(0)
      .onGlobeClick(({lat,lng})=>{const city=nearest(lat,lng,true)||nearest(lat,lng);if(city)selectCity(city);})
      .onGlobeReady(()=>{$('globe-loading').hidden=true;installLiveSun(globe);});
    S.globe=globe;
    globe.renderer().setPixelRatio(Math.min(1.5,devicePixelRatio||1));
    globe.controls().autoRotateSpeed=.24;
    globe.controls().enableDamping=true;
    globe.controls().minDistance=101;
    globe.controls().maxDistance=550;
    globe.pointOfView(homeView(),0);
    // More contrast than the stock even lighting, with a warm solar key light.
    const lights=globe.lights();
    for(const light of lights){
      if(light.isAmbientLight){light.intensity=.85;light.color.set('#b9d1ff');}
      if(light.isDirectionalLight){light.intensity=2.1;light.color.set('#fff0d3');light.position.set(-120,100,180);}
    }
    const mat=globe.globeMaterial();
    mat.shininess=9;
    mat.bumpScale=.16;
    rotate();
    // Globe.gl 2.33 has no onRingClick API. The ring layer can intercept
    // its globe click handler, so resolve an otherwise-unhandled short tap
    // to the nearest twin on the underlying sphere.
    let down=null;
    stage.addEventListener('pointerdown',e=>{down={x:e.clientX,y:e.clientY};},{passive:true});
    stage.addEventListener('pointerup',e=>{
      if(!down||e.button!==0||e.target.tagName!=='CANVAS'||Math.hypot(e.clientX-down.x,e.clientY-down.y)>5){down=null;return;}
      down=null;
      const serial=S.selectionSerial,rect=stage.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
      requestAnimationFrame(()=>{
        if(S.mode!=='globe'||S.selectionSerial!==serial)return;
        const coords=globe.toGlobeCoords(x,y),d=coords&&nearest(coords.lat,coords.lng,true);
        if(d)selectCity(d);
      });
    },{passive:true});
    window.addEventListener('resize',resizeGlobe);
  }
  function renderList(){
    const query=$('globe-search').value.trim().toLocaleLowerCase();
    const sorted=S.cities.slice().sort((a,b)=>b.ghi_kwh_m2-a.ghi_kwh_m2);
    const filtered=sorted.map((d,index)=>({d,index})).filter(({d})=>(S.filter==='all'||!!d.twin)&&(!query||(d.name+' '+d.country).toLocaleLowerCase().includes(query)));
    const rows=filtered.map(({d,index})=>{
      const b=document.createElement('button');
      b.type='button';b.className='atlas-row'+(S.selected===d?' active':'');
      b.dataset.city=d.name;b.dataset.twin=d.twin||'';
      b.style.setProperty('--city-color',resourceColor(d.ghi_kwh_m2));
      b.innerHTML='<span class="atlas-rank">'+String(index+1).padStart(2,'0')+'</span><span class="atlas-dot"></span><span class="atlas-city"><strong>'+esc(d.name)+(d.twin?'<span class="atlas-twin-pill">TWIN</span>':'')+'</strong><small>'+esc(d.country)+(d.twin&&!openable(d)?' · Publishing':'')+'</small></span><span class="atlas-val">'+fmt(d.ghi_kwh_m2)+'</span>';
      b.addEventListener('click',()=>selectCity(d));
      return b;
    });
    if(!rows.length){const empty=document.createElement('div');empty.className='atlas-empty';empty.textContent='No cities match your search.';rows.push(empty);}
    $('globe-city-list').replaceChildren(...rows);
    $('globe-city-count').textContent=fmt(S.cities.length);
    $('stat-cities').textContent=fmt(S.cities.length);
    $('stat-city-label').textContent=S.real?'GLOBAL CITIES':'ILLUSTRATIVE CITIES';
    $('stat-weather-label').textContent=S.real?'2025 WEATHER MODEL':'2025 MODEL TARGET';
    const twins=S.cities.filter(d=>d.twin),live=twins.filter(d=>S.published.has(d.twin)).length;
    $('stat-twins').textContent=fmt(twins.length);
    $('stat-twin-label').textContent='TWIN LOCATIONS · '+live+' LIVE';
    $('atlas-twins').textContent='Digital twins ('+twins.length+')';
    $('atlas-source').textContent=S.real?'2025 annual irradiance · PV estimate per kWp':'Illustrative city preview · Awaiting world weather data';
    $('globe-nyc-note').textContent=live?live+' LIVE DIGITAL TWIN'+(live===1?'':'S')+' · REAL ROOFTOP DATA':'ILLUSTRATIVE DIGITAL TWIN AVAILABLE';
    $('globe-explore').querySelector('span').textContent='Explore '+featuredTwin().name;
  }
  function featuredTwin(){
    return S.cities.find(d=>d.twin==='nyc'&&S.published.has(d.twin)) || S.cities.find(d=>S.published.has(d.twin)) || S.cities.find(d=>d.twin==='nyc') || nycFallback;
  }
  function applyManifest(rows,manifest) {
    const byCityName=new Map(manifest.map(c=>[c.name.split('·')[0].trim().toLowerCase(),c.id]));
    return rows.map(d=>({...d,twin:d.twin||byCityName.get(d.name.toLowerCase())||null}));
  }
  async function loadInsights(manifest) {
    const version=++S.insightVersion;
    const records=(await Promise.all(manifest.map(async c=>{
      try {
        const meta=await SolarTwin.getCityMeta(c.id);
        const t=meta.totals;
        if(!t||!Number.isFinite(t.annual_mwh)||t.annual_mwh<0)return null;
        const ratio=Number.isFinite(t.naive_overestimate)?t.naive_overestimate:
          t.annual_mwh>0&&Number.isFinite(t.unshaded_mwh)?t.unshaded_mwh/t.annual_mwh:null;
        return {id:c.id,name:meta.name||c.name,annual:t.annual_mwh,homes:Number.isFinite(t.homes_powered)?t.homes_powered:null,ratio};
      } catch(_){return null;}
    }))).filter(Boolean);
    if(version!==S.insightVersion)return;
    const ranks=records.filter(r=>Number.isFinite(r.ratio)&&r.ratio>=1).sort((a,b)=>b.ratio-a.ratio).slice(0,3);
    $('shading-ranks').replaceChildren(...(ranks.length?ranks.map(r=>{
      const li=document.createElement('li'),b=document.createElement('button');
      b.type='button';b.innerHTML='<span>'+esc(r.name)+'</span><strong>'+r.ratio.toFixed(2)+'×</strong>';
      b.title='Naive tools overestimate modeled PV by '+r.ratio.toFixed(2)+'×';
      b.addEventListener('click',()=>{const d=S.cities.find(d=>d.twin===r.id);if(d)selectCity(d);});
      li.append(b);return li;
    }):[Object.assign(document.createElement('li'),{textContent:'District comparisons not yet available.'})]));
    $('shading-coverage').textContent=records.length+' of '+manifest.length+' published districts · naive / modeled PV';
    $('stat-energy').textContent=records.length?fmt(records.reduce((n,r)=>n+r.annual,0)):'—';
    const homes=records.filter(r=>r.homes!==null);
    $('stat-homes').textContent=homes.length?fmt(homes.reduce((n,r)=>n+r.homes,0)):'—';
    $('stat-energy').title='Sum of modeled rooftop PV across '+records.length+' published districts';
    $('stat-homes').title='Sum of homes equivalents across '+homes.length+' published districts';
  }
  async function refresh(){
    if(S.refreshing)return;S.refreshing=true;
    try{
      const citiesPromise=SolarTwin.listCities();
      let exists=true;
      // Avoid directory requests on GitHub Pages (which returns 404).
      if(LOCAL_DEV){
        try{
          const r=await fetch('../data/',{cache:'no-store',signal:timeoutSignal(4000)});
          if(r.ok && (r.headers.get('content-type')||'').includes('text/html')){
            const listing=await r.text();
            if(/Directory listing for/i.test(listing))exists=[...new DOMParser().parseFromString(listing,'text/html').querySelectorAll('a[href]')].some(a=>a.getAttribute('href').replace(/^\.\//,'')==='world.json');
          }
        }catch(_){}
      }
      let world=S.world||preview,real=S.real;
      if(exists){
        try{
          const r=await fetch('../data/world.json',{cache:LOCAL_DEV?'no-store':'default',signal:timeoutSignal(6000)});
          if(!r.ok)throw Error('No world data');
          const rows=await r.json();
          if(!Array.isArray(rows))throw Error('Invalid world data');
          const normalized=rows.filter(d=>d&&d.name&&Number.isFinite(+d.lat)&&Number.isFinite(+d.lon)&&Number.isFinite(+d.ghi_kwh_m2)&&+d.ghi_kwh_m2>0)
            .map(d=>({...d,lat:+d.lat,lon:+d.lon,ghi_kwh_m2:+d.ghi_kwh_m2,pv_kwh_kwp:d.pv_kwh_kwp!=null?+d.pv_kwh_kwp:NaN}));
          if(normalized.length){world=normalized;real=true;S.world=world;}
        }catch(_){/* Keep last valid snapshot. */}
      }
      const published=await citiesPromise;
      if(published)S.manifest=published;
      const next=applyManifest(world,S.manifest);
      const ids=new Set(S.manifest.map(c=>c.id));
      const changed=JSON.stringify(next)!==JSON.stringify(S.cities)||JSON.stringify([...ids])!==JSON.stringify([...S.published])||real!==S.real;
      S.published=ids;S.real=real;
      if(changed){S.cities=next;S.selected=null;}
      if(changed||!S.dataRendered)renderGlobeData();
      renderList();
      // Metadata only: no geometry, raster or splat downloads on the globe.
      setTimeout(()=>loadInsights(S.manifest),0);
    }finally{S.refreshing=false;}
  }
  function showInfo(d,message){
    S.selected=d;renderList();
    $('globe-info').innerHTML='<button type="button" class="icon-button" id="globe-info-close" aria-label="Close city information"><svg class="icon"><use href="#i-close"/></svg></button><div class="info-eyebrow">'+(d.twin?'DIGITAL TWIN':'SOLAR RESOURCE')+'</div><h3>'+esc(d.name)+'</h3><p>'+esc(d.country)+'</p><div class="info-metrics"><div><strong>'+fmt(d.ghi_kwh_m2)+'</strong><span>kWh/m² / year · GHI</span></div><div><strong>'+fmt(d.pv_kwh_kwp)+'</strong><span>kWh/kWp · PV estimate</span></div></div><p>'+esc(message||'Digital twin: coming soon')+(S.real?'':' · Illustrative preview')+'</p>';
    $('globe-info').hidden=false;
    $('globe-info-close').addEventListener('click',()=>{$('globe-info').hidden=true;S.selected=null;renderList();rotate(true);});
  }
  function selectCity(d){
    if(S.mode!=='globe')return;
    ++S.selectionSerial;
    d=canonical(d);
    if(openable(d)){flyToTwin(d);return;}
    if(d.twin)refresh().then(()=>{if(S.mode==='globe'&&S.selected===d&&openable(d))flyToTwin(d);});
    rotate(false);
    S.globe?.pointOfView({lat:d.lat,lng:d.lon,altitude:1.05},1000);
    showInfo(d,d.twin?'Digital twin: data publishing · coming soon':'Digital twin: coming soon');
  }
  async function flyToTwin(d,story=false){
    if(S.mode!=='globe')return false;
    const token=++S.flight;
    S.mode='flight';S.globe?.resumeAnimation();if(S.globe)S.globe.controls().autoRotate=false;
    $('globe-info').hidden=true;$('globe-view').classList.add('flying');
    $('globe-flight-city').textContent=d.name;
    $('globe-flight-status').textContent='Descending to the district…';
    $('globe-flight').hidden=true;
    const time=matchMedia('(prefers-reduced-motion: reduce)').matches?100:1850;
    S.globe?.pointOfView({lat:d.lat,lng:d.lon,altitude:.05},time);
    // Let the descent animate before WebGL city initialization competes for CPU.
    await delay(time*.75);
    if(token!==S.flight)return false;
    $('globe-flight').hidden=false;
    let ok=false;
    try{ok=await SolarTwin.openTwin(d.twin,message=>{$('globe-flight-status').textContent=message;});}catch(_){}
    if(token!==S.flight)return false;
    if(!ok){
      S.mode='globe';$('globe-view').classList.remove('flying');$('globe-flight').hidden=true;
      S.globe?.pointOfView({lat:d.lat,lng:d.lon,altitude:1.05},700);
      showInfo(d,'Digital twin: rooftop files are not ready yet.');
      return false;
    }
    await delay(time*.25);
    if(token!==S.flight)return false;
    S.mode='city';
    $('app').inert=false;$('app').removeAttribute('aria-hidden');
    $('globe-view').inert=true;$('globe-view').setAttribute('aria-hidden','true');
    document.body.classList.remove('globe-active');
    SolarTwin.resizeCity();
    await delay(720);
    if(token!==S.flight)return false;
    S.globe?.pauseAnimation();$('globe-flight').hidden=true;
    $('globe-view').classList.remove('flying');
    if(story)SolarTwin.startStory();
    return true;
  }
  function backToGlobe(){
    if(S.mode==='globe')return;
    ++S.flight;S.mode='globe';
    SolarTwin.leaveCity();
    $('app').inert=true;$('app').setAttribute('aria-hidden','true');
    $('globe-view').inert=false;$('globe-view').removeAttribute('aria-hidden');
    $('globe-flight').hidden=true;$('globe-view').classList.remove('flying');
    document.body.classList.add('globe-active');
    S.globe?.resumeAnimation();resizeGlobe();
    S.globe?.pointOfView(homeView(),1000);
    rotate(true);
    refresh();
  }
  async function startStory(){
    if(S.mode==='flight')return;
    if(S.mode==='city'){backToGlobe();await delay(900);}
    if(S.mode!=='globe')return;
    const d=featuredTwin();
    flyToTwin(d,true);
  }
  function init(){
    const mobile=matchMedia('(max-width:820px)');
    const sheet=$('atlas-sheet-toggle');
    function setSheet(expanded){
      sheet.setAttribute('aria-expanded',String(expanded));
      $('globe-view').classList.toggle('atlas-expanded',expanded);
    }
    setSheet(!mobile.matches);
    mobile.addEventListener('change',()=>setSheet(!mobile.matches));
    sheet.addEventListener('click',()=>setSheet(sheet.getAttribute('aria-expanded')!=='true'));
    renderList();
    try{setupGlobe();}
    catch(error){$('globe-loading').innerHTML='<span>3D globe unavailable · select a city from the atlas</span>';}
    refresh();setInterval(()=>{if(S.mode==='globe')refresh();},25000);
    $('globe-search').addEventListener('input',renderList);
    for(const filter of ['all','twins'])$('atlas-'+filter).addEventListener('click',()=>{
      S.filter=filter;
      for(const f of ['all','twins']){$('atlas-'+f).classList.toggle('selected',f===filter);$('atlas-'+f).setAttribute('aria-pressed',String(f===filter));}
      renderList();
    });
    $('globe-explore').addEventListener('click',()=>flyToTwin(featuredTwin()));
    $('globe-story').addEventListener('click',startStory);
    $('globe-back').addEventListener('click',backToGlobe);
    $('globe-rotate').addEventListener('click',()=>rotate(!S.rotating));
    $('globe-reset').addEventListener('click',()=>{S.globe?.pointOfView(homeView(),900);$('globe-info').hidden=true;S.selected=null;renderList();rotate(true);});
    for(const [id,mult] of [['globe-plus',.75],['globe-minus',1.33]])$(id).addEventListener('click',()=>{
      if(!S.globe)return;
      const v=S.globe.pointOfView();
      S.globe.pointOfView({...v,altitude:clamp(v.altitude*mult,.2,4.2)},350);
    });
    document.addEventListener('keydown',e=>{
      if(e.key.toLowerCase()==='g'&&!/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)&&!e.target.isContentEditable)backToGlobe();
    });
    if(new URLSearchParams(location.search).get('view')==='city')flyToTwin(nycFallback);
  }
  window.SolarGlobe=Object.freeze({startStory,backToGlobe,
    // Read-only projection for browser verification of the actual 3D canvas.
    pointScreen:(name,fraction=.5,latOffset=0,lonOffset=0)=>{
      const d=S.cities.find(c=>c.name===name);
      if(!d||!S.globe)return null;
      const p=S.globe.getScreenCoords(d.lat+latOffset,d.lon+lonOffset,height(d)*fraction);
      const rect=$('earth-stage').getBoundingClientRect();
      return {x:rect.left+p.x,y:rect.top+p.y};
    },
    snapshot:()=>({mode:S.mode,ready:!!S.globe&&$('globe-loading').hidden,cities:S.cities.length,real:S.real,published:[...S.published],rings:S.globe?.ringsData().length||0,labels:S.globe?.htmlElementsData().filter(d=>d.showLabel).length||0,rotating:S.rotating,view:S.globe?.pointOfView()})});
  init();
})();
