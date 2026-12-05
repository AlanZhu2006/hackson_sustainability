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
  const palette = [[13,8,135],[126,3,168],[204,71,120],[248,149,64],[240,249,33]];
  const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
  const resourceColor = (value, alpha=1) => {
    const t=clamp((value-800)/1400,0,1)*(palette.length-1), i=Math.min(palette.length-2,Math.floor(t)), f=t-i;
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
  const S={globe:null,cities:preview.slice(),published:new Set(),real:false,selected:null,beat:1,story:false,storyToken:0,rendering:false,rotating:!matchMedia('(prefers-reduced-motion: reduce)').matches,mode:'globe',flight:0,refreshing:false,selectionSerial:0,dataRendered:false,manifest:[]};
  const home={lat:24,lng:-51,altitude:1.64};
  const homeView=()=>({...home,altitude:matchMedia('(max-width:820px)').matches?1.95:home.altitude});
  const motionDuration=ms=>matchMedia('(prefers-reduced-motion: reduce)').matches?0:ms;
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const openable=d=>d.twin && (S.published.has(d.twin)||d.twin==='nyc');
  const height=d=>clamp(d.ghi_kwh_m2/2200,.2,1.25)*.12;
  const pixelRatio=()=>Math.min(devicePixelRatio||1,matchMedia('(max-width:820px), (pointer:coarse)').matches?1.25:1.75);
  // Software WebGL has no multisample/fill-rate accelerator. Preserve the
  // CSS size and a crisp UI, but limit the moving globe's backing buffer.
  let softwareGlobe=false;
  const globePixelRatio=()=>softwareGlobe?Math.min(pixelRatio(),.80):pixelRatio();
  function softwareRenderer(gl){
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    return /swiftshader|llvmpipe|software/i.test(info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER));
  }
  function usesSoftwareWebGL(){
    // Multisampling on SwiftShader is prohibitively expensive. Probe a tiny
    // context before creating the globe so actual GPUs retain antialiasing.
    try{
      const probe=document.createElement('canvas');probe.width=probe.height=1;
      const gl=probe.getContext('webgl2',{antialias:false});
      if(!gl)return false;
      const software=softwareRenderer(gl);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return software;
    }catch(_){return false;}
  }
  const canonical=d=>S.cities.find(c=>c.name===d.name&&c.country===d.country)||d;
  const cityLabel=raw=>{const d=canonical(raw);return '<div class="globe-tip"><strong>'+esc(d.name)+' · '+esc(d.country)+'</strong><span>Solar resource <b>'+fmt(d.ghi_kwh_m2)+'</b> kWh/m²/yr</span><span>PV estimate <b>'+fmt(d.pv_kwh_kwp)+'</b> kWh/kWp</span>'+(d.twin?'<span>'+(openable(d)?'Explore city twin':'Twin publishing')+'</span>':'')+(!S.real?'<span>Illustrative preview</span>':'')+'</div>';};
  let hoverTimer=0, hoverTwin=null;
  function queuePreload(d){
    const city=canonical(d||{});
    const id=city.twin&&S.published.has(city.twin)?city.twin:null;
    if(id===hoverTwin)return;
    clearTimeout(hoverTimer);hoverTwin=id;
    if(id)hoverTimer=setTimeout(()=>{if(S.mode==='globe'&&!document.hidden)SolarTwin.preloadTwin(id);},120);
  }
  function preloadOnIntent(el,d){
    el.addEventListener('pointerenter',()=>queuePreload(d));
    el.addEventListener('pointerleave',()=>queuePreload(null));
    el.addEventListener('focus',()=>queuePreload(d));
    el.addEventListener('blur',()=>queuePreload(null));
  }
  function marker(d) {
    if(d.base){
      const ring=document.createElement('button');
      ring.type='button';ring.className='globe-base-ring';
      ring.setAttribute('aria-label','Explore '+d.name+' twin');ring.title=d.name+' · Digital twin';
      ring.addEventListener('click',e=>{e.stopPropagation();selectCity(d);});
      ring.addEventListener('pointerdown',e=>e.stopPropagation());
      preloadOnIntent(ring,d);
      return ring;
    }
    const el=document.createElement('div');
    el.className='globe-beacon';
    const button=document.createElement('button');
    button.type='button';button.className='globe-marker';
    button.dataset.twin=d.twin;
    button.innerHTML='<strong>'+esc(d.name)+'</strong>';
    button.title='Explore '+d.name;
    button.addEventListener('click',e=>{e.stopPropagation();selectCity(d);});
    button.addEventListener('pointerdown',e=>e.stopPropagation());
    preloadOnIntent(button,d);
    el.append(button);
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
          outgoingLight = mix(outgoingLight * .33 + solarNight * .85, outgoingLight, solarDay);
          #include <opaque_fragment>`);
      };
      mat.needsUpdate=true;
      $('globe-sun-label').hidden=false;
      setInterval(()=>{if(S.rendering)update();},60000);
    };
    image.src='vendor/img/earth-night.jpg';
  }
  function rotate(value=S.rotating) {
    S.rotating=value;
    if(S.globe)S.globe.controls().autoRotate=value&&S.mode==='globe'&&!document.hidden;
    const b=$('globe-rotate');
    b.innerHTML='<svg class="icon"><use href="#i-'+(value?'pause':'play')+'"/></svg>';
    b.title=value?'Pause globe rotation':'Resume globe rotation';
    b.setAttribute('aria-label',b.title);
  }
  function setGlobeRendering(active){
    if(!S.globe)return;
    const visible=active&&!document.hidden;
    S.rendering=visible;
    if(visible)S.globe.resumeAnimation();
    else S.globe.pauseAnimation();
    S.globe.controls().autoRotate=visible&&S.rotating&&S.mode==='globe';
  }
  document.addEventListener('visibilitychange',()=>setGlobeRendering(S.mode!=='city'));
  function resizeGlobe(){
    const stage=$('earth-stage');
    if(S.globe){
      S.globe.renderer().setPixelRatio(globePixelRatio());
      S.globe.width(stage.clientWidth).height(stage.clientHeight);
    }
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
    // Only the two anchor twins need persistent labels. Static, clickable
    // hairline rings identify all twins without continuous decorative animation.
    const labeled=new Set(['nyc','tokyo'].filter(id=>twins.some(d=>d.twin===id&&openable(d))));
    const copies=rows=>rows.map(d=>({...d}));
    S.globe.pointsData(copies(S.cities)).htmlElementsData([
      ...twins.filter(d=>labeled.has(d.twin)).map(d=>({...d,showLabel:true})),
      ...twins.map(d=>({...d,base:true}))
    ]);
    S.dataRendered=true;
  }
  function setupGlobe(){
    if(!window.Globe)throw new Error('Globe library is unavailable');
    const stage=$('earth-stage');
    softwareGlobe=usesSoftwareWebGL();
    const globe=Globe({animateIn:false,rendererConfig:{antialias:!softwareGlobe,alpha:true}})(stage)
      .width(stage.clientWidth).height(stage.clientHeight)
      .backgroundColor('rgba(0,0,0,0)')
      .globeImageUrl('vendor/img/earth-blue-marble.jpg')
      .showAtmosphere(true).atmosphereColor('#8392a5').atmosphereAltitude(.065)
      .pointLat('lat').pointLng('lon')
      .pointAltitude(height).pointRadius(d=>d.twin ? .35 : .22)
      .pointColor(d=>resourceColor(d.ghi_kwh_m2)).pointResolution(6)
      .pointLabel(cityLabel).pointsTransitionDuration(0)
      .onPointClick(d=>selectCity(d))
      .onPointHover(d=>{stage.style.cursor=d?'pointer':'grab';queuePreload(d);})
      .htmlLat('lat').htmlLng('lon').htmlAltitude(d=>d.base ? .01 : height(d)+.003).htmlElement(marker)
      .onGlobeClick(({lat,lng})=>{const city=nearest(lat,lng,true)||nearest(lat,lng);if(city)selectCity(city);})
      .onGlobeReady(()=>{$('globe-loading').hidden=true;installLiveSun(globe);});
    S.globe=globe;
    softwareGlobe=softwareRenderer(globe.renderer().getContext());
    globe.renderer().setPixelRatio(globePixelRatio());
    globe.controls().autoRotateSpeed=.10;
    globe.controls().enableDamping=true;
    globe.controls().minDistance=101;
    globe.controls().maxDistance=550;
    globe.pointOfView(homeView(),0);
    // More contrast than the stock even lighting, with a warm solar key light.
    const lights=globe.lights();
    for(const light of lights){
      if(light.isAmbientLight){light.intensity=.95;light.color.set('#e0e5ef');}
      if(light.isDirectionalLight){light.intensity=1.75;light.color.set('#fff7e9');light.position.set(-120,100,180);}
    }
    const mat=globe.globeMaterial();
    mat.shininess=3;
    setGlobeRendering(true);rotate();
    // A small projected column/ring can be hard to tap on touch devices.
    // Resolve an otherwise-unhandled short tap to a nearby twin on the sphere.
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
    const sorted=S.cities.filter(d=>d.twin && openable(d)).sort((a,b)=>a.name.localeCompare(b.name));
    const filtered=sorted.filter(d=>!query||(d.name+' '+d.country).toLocaleLowerCase().includes(query));
    const rows=filtered.map(d=>{
      const b=document.createElement('button');
      b.type='button';b.className='atlas-row'+(S.selected===d?' active':'');
      b.dataset.city=d.name;b.dataset.twin=d.twin||'';
      b.style.setProperty('--city-color',resourceColor(d.ghi_kwh_m2));
      b.innerHTML='<span class="atlas-dot"></span><span class="atlas-city"><strong>'+esc(d.name)+'</strong><small>'+esc(d.country)+'</small></span><span class="atlas-val">'+fmt(d.ghi_kwh_m2)+'</span>';
      b.title='Explore '+d.name+' · '+fmt(d.ghi_kwh_m2)+' kWh/m²/yr';
      b.addEventListener('click',()=>selectCity(d));
      preloadOnIntent(b,d);
      return b;
    });
    if(!rows.length){const empty=document.createElement('div');empty.className='atlas-empty';empty.textContent='No cities match your search.';rows.push(empty);}
    $('globe-city-list').replaceChildren(...rows);
    const live=S.cities.filter(d=>S.published.has(d.twin)).length;
    $('atlas-pill-label').textContent=(live||sorted.length)+' city twins';
    $('globe-nyc-note').textContent=live&&S.real?live+' city twins · 2025 weather · 1.2 T shadow rays':'City preview · awaiting published data';
    $('globe-explore').querySelector('span').textContent='Explore '+featuredTwin().name;
  }
  function featuredTwin(){
    return S.cities.find(d=>d.twin==='nyc'&&S.published.has(d.twin)) || S.cities.find(d=>S.published.has(d.twin)) || S.cities.find(d=>d.twin==='nyc') || nycFallback;
  }
  function applyManifest(rows,manifest) {
    const byCityName=new Map(manifest.map(c=>[c.name.split('·')[0].trim().toLowerCase(),c.id]));
    return rows.map(d=>({...d,twin:d.twin||byCityName.get(d.name.toLowerCase())||null}));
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
      if(changed||!S.dataRendered){renderGlobeData();renderList();}
    }finally{S.refreshing=false;}
  }
  function showInfo(d,message){
    S.selected=d;renderList();setSheet(false);
    $('globe-info').innerHTML='<button type="button" class="icon-button" id="globe-info-close" aria-label="Close city information"><svg class="icon"><use href="#i-close"/></svg></button><div class="info-eyebrow">'+(d.twin?'DIGITAL TWIN':'SOLAR RESOURCE')+'</div><h3>'+esc(d.name)+'</h3><p>'+esc(d.country)+'</p><div class="info-metrics"><div><strong>'+fmt(d.ghi_kwh_m2)+'</strong><span>kWh/m² / year · GHI</span></div><div><strong>'+fmt(d.pv_kwh_kwp)+'</strong><span>kWh/kWp · PV estimate</span></div></div><p>'+esc(message||'Digital twin: coming soon')+(S.real?'':' · Illustrative preview')+'</p>';
    $('globe-info').hidden=false;
    $('globe-info-close').addEventListener('click',()=>{$('globe-info').hidden=true;S.selected=null;renderList();rotate(!!motionDuration(1));});
  }
  function selectCity(d){
    if(S.mode!=='globe')return;
    ++S.selectionSerial;
    stopStory();
    d=canonical(d);
    if(openable(d)){flyToTwin(d);return;}
    if(d.twin)refresh().then(()=>{if(S.mode==='globe'&&S.selected===d&&openable(d))flyToTwin(d);});
    rotate(false);
    S.globe?.pointOfView({lat:d.lat,lng:d.lon,altitude:1.05},motionDuration(1000));
    showInfo(d,d.twin?'Digital twin: data publishing · coming soon':'Digital twin: coming soon');
  }
  async function flyToTwin(d,beat=2){
    if(S.mode!=='globe')return false;
    const token=++S.flight;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    S.mode='flight';clearTimeout(hoverTimer);hoverTwin=null;
    setSheet(false);setNavigation(1);setGlobeRendering(true);
    if(S.globe){S.globe.controls().autoRotate=false;S.globe.controls().enabled=false;}
    $('globe-info').hidden=true;$('globe-view').classList.add('flying');
    $('globe-flight-city').textContent=d.name;
    $('globe-flight-status').textContent='Opening city twin…';
    $('globe-flight').hidden=true;
    // Fetch and parse assets during one eased camera descent. Start the
    // city renderer near the end, then crossfade directly into its first
    // rendered frame. No opaque intermediate splash on a warm flight.
    SolarTwin.prepareTwin(d.twin);
    const time=reduced?0:1250;
    S.globe?.pointOfView({lat:d.lat,lng:d.lon,altitude:.055},time);
    const motion=delay(time+60).then(()=>{if(token===S.flight&&S.mode==='flight')setGlobeRendering(false);});
    await delay(time*.68);
    if(token!==S.flight)return false;
    SolarTwin.setBeat(beat);
    const loadingTimer=setTimeout(()=>{if(token===S.flight&&S.mode==='flight')$('globe-flight').hidden=false;},850);
    let ok=false;
    try{ok=await SolarTwin.openTwin(d.twin,message=>{$('globe-flight-status').textContent=message;});}catch(_){}
    clearTimeout(loadingTimer);
    await motion;
    if(token!==S.flight)return false;
    if(!ok){
      SolarTwin.leaveCity();
      S.mode='globe';setNavigation(1);$('globe-view').classList.remove('flying');$('globe-flight').hidden=true;
      if(S.globe)S.globe.controls().enabled=true;
      S.globe?.pointOfView({lat:d.lat,lng:d.lon,altitude:1.05},reduced?0:700);
      setGlobeRendering(true);rotate(false);
      showInfo(d,'City twin files are not ready yet.');
      return false;
    }
    // Freeze the final globe frame underneath the city opacity transition.
    // Both views never run continuously once one is active.
    setGlobeRendering(false);
    $('globe-flight').hidden=true;
    S.mode='city';
    $('app').inert=false;$('app').removeAttribute('aria-hidden');
    $('globe-view').inert=true;$('globe-view').setAttribute('aria-hidden','true');
    setNavigation(beat);
    document.body.classList.remove('globe-active');
    await delay(reduced?0:420);
    if(token!==S.flight)return false;
    $('globe-view').classList.remove('flying');
    return true;
  }
  function setNavigation(beat){
    S.beat=beat;
    for(const b of document.querySelectorAll('[data-step]')){
      if(Number(b.dataset.step)===beat)b.setAttribute('aria-current','step');else b.removeAttribute('aria-current');
      b.disabled=S.mode==='flight'&&Number(b.dataset.step)!==1;
    }
  }
  function setSheet(expanded){
    $('atlas-sheet-toggle').setAttribute('aria-expanded',String(expanded));
    $('atlas-sheet-content').hidden=!expanded;
    $('globe-view').classList.toggle('atlas-expanded',expanded);
    if(expanded)$('globe-info').hidden=true;
  }
  function backToGlobe(cancelStory=true){
    if(cancelStory)stopStory();
    if(S.mode==='globe')return;
    ++S.flight;S.mode='globe';
    SolarTwin.leaveCity();
    $('app').inert=true;$('app').setAttribute('aria-hidden','true');
    $('globe-view').inert=false;$('globe-view').removeAttribute('aria-hidden');
    $('globe-flight').hidden=true;$('globe-view').classList.remove('flying');
    document.body.classList.add('globe-active');
    setNavigation(1);setSheet(false);
    $('globe-search').value='';renderList();
    if(S.globe)S.globe.controls().enabled=true;
    setGlobeRendering(true);resizeGlobe();
    S.globe?.pointOfView(homeView(),matchMedia('(prefers-reduced-motion: reduce)').matches?0:1000);
    rotate(!!motionDuration(1));
    refresh();
  }
  async function goToBeat(beat){
    stopStory();
    if(beat===1){backToGlobe(false);return;}
    if(S.mode==='city'){SolarTwin.setBeat(beat);setNavigation(beat);}
    else if(S.mode==='globe')await flyToTwin(featuredTwin(),beat);
  }
  function updateStoryButton(){
    const b=$('story-btn');
    b.classList.toggle('active',S.story);
    b.setAttribute('aria-pressed',String(S.story));
    b.innerHTML='<svg class="icon"><use href="#i-'+(S.story?'pause':'play')+'"/></svg><span>'+(S.story?'End story':'Story mode')+'</span>';
  }
  function stopStory(pausePlayback=true){
    if(!S.story)return;
    S.story=false;++S.storyToken;updateStoryButton();
    if(pausePlayback)SolarTwin.pauseSun(false);
  }
  async function startStory(){
    if(S.story){stopStory();return;}
    if(S.mode==='flight')return;
    S.story=true;const token=++S.storyToken;
    updateStoryButton();
    if(S.mode==='city')backToGlobe(false);
    await delay(3600);
    if(!S.story||token!==S.storyToken)return;
    const ok=await flyToTwin(featuredTwin(),2);
    if(!S.story||token!==S.storyToken)return;
    if(!ok){stopStory();return;}
    await delay(2400);
    if(!S.story||token!==S.storyToken)return;
    SolarTwin.startSun(true,9500);
    await delay(10500);
    if(!S.story||token!==S.storyToken)return;
    SolarTwin.setBeat(3);setNavigation(3);
    await delay(5000);
    if(S.story&&token===S.storyToken)stopStory();
  }
  function init(){
    const sheet=$('atlas-sheet-toggle');
    setSheet(false);
    sheet.addEventListener('click',()=>setSheet(sheet.getAttribute('aria-expanded')!=='true'));
    renderList();
    try{setupGlobe();}
    catch(error){$('globe-loading').innerHTML='<span>3D globe unavailable · select a city from the atlas</span>';}
    refresh();setInterval(()=>{if(S.mode==='globe'&&!document.hidden)refresh();},25000);
    $('globe-search').addEventListener('input',renderList);
    $('globe-explore').addEventListener('click',()=>{stopStory();flyToTwin(featuredTwin());});
    $('globe-explore').addEventListener('pointerenter',()=>queuePreload(featuredTwin()));
    $('globe-explore').addEventListener('pointerleave',()=>queuePreload(null));
    $('globe-explore').addEventListener('focus',()=>queuePreload(featuredTwin()));
    $('globe-explore').addEventListener('blur',()=>queuePreload(null));
    $('story-btn').addEventListener('click',startStory);
    for(const b of document.querySelectorAll('[data-step]'))b.addEventListener('click',()=>goToBeat(Number(b.dataset.step)));
    $('city-next').addEventListener('click',()=>goToBeat(3));
    $('globe-rotate').addEventListener('click',()=>rotate(!S.rotating));
    $('globe-reset').addEventListener('click',()=>{S.globe?.pointOfView(homeView(),motionDuration(900));$('globe-info').hidden=true;S.selected=null;renderList();rotate(!!motionDuration(1));});
    for(const [id,mult] of [['globe-plus',.75],['globe-minus',1.33]])$(id).addEventListener('click',()=>{
      if(!S.globe)return;
      const v=S.globe.pointOfView();
      S.globe.pointOfView({...v,altitude:clamp(v.altitude*mult,.2,4.2)},motionDuration(350));
    });
    document.addEventListener('keydown',e=>{
      if(e.key.toLowerCase()==='g'&&!/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)&&!e.target.isContentEditable)backToGlobe();
    });
    if(new URLSearchParams(location.search).get('view')==='city')flyToTwin(nycFallback);
  }
  window.SolarGlobe=Object.freeze({startStory,stopStory,backToGlobe,
    // Read-only projection for browser verification of the actual 3D canvas.
    pointScreen:(name,fraction=.5,latOffset=0,lonOffset=0)=>{
      const d=S.cities.find(c=>c.name===name);
      if(!d||!S.globe)return null;
      const p=S.globe.getScreenCoords(d.lat+latOffset,d.lon+lonOffset,height(d)*fraction);
      const rect=$('earth-stage').getBoundingClientRect();
      return {x:rect.left+p.x,y:rect.top+p.y};
    },
    snapshot:()=>({mode:S.mode,beat:S.beat,story:S.story,ready:!!S.globe&&$('globe-loading').hidden,cities:S.cities.length,real:S.real,published:[...S.published],rings:S.globe?.htmlElementsData().filter(d=>d.base).length||0,rendering:S.rendering,pixelRatio:globePixelRatio(),frames:S.globe?.renderer().info.render.frame??0,labels:S.globe?.htmlElementsData().filter(d=>d.showLabel).length||0,rotating:S.rotating,view:S.globe?.pointOfView()})});
  init();
})();
