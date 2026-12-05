import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';

// The GPU draws every measured sample. Irregular point size and two Gaussian
// lobes give the cloud a gentle luminous edge without a full-screen bloom pass.
const pointVertex = /* glsl */`
  attribute float aIrr;
  uniform float uLayer;
  uniform float uResolution;
  uniform float uProjectionScale;
  uniform float uPixelRatio;
  uniform float uReveal;
  uniform float uThreshold;
  uniform float uHeightView;
  uniform float uMaxHeight;
  uniform float uFogDist;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vHalo;
  float noise(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  vec3 plasma(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 a = vec3(0.051, 0.031, 0.529);
    vec3 b = vec3(0.494, 0.012, 0.659);
    vec3 c = vec3(0.800, 0.278, 0.471);
    vec3 d = vec3(0.973, 0.584, 0.251);
    vec3 e = vec3(0.941, 0.976, 0.129);
    if(t < .25) return mix(a,b,t*4.0);
    if(t < .50) return mix(b,c,(t-.25)*4.0);
    if(t < .75) return mix(c,d,(t-.50)*4.0);
    return mix(d,e,(t-.75)*4.0);
  }
  vec3 elevation(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 a = vec3(0.078,0.149,0.420);
    vec3 b = vec3(0.114,0.416,0.667);
    vec3 c = vec3(0.082,0.718,0.804);
    vec3 d = vec3(0.463,0.937,0.827);
    vec3 e = vec3(1.,0.961,0.769);
    if(t < .25) return mix(a,b,t*4.0);
    if(t < .50) return mix(b,c,(t-.25)*4.0);
    if(t < .75) return mix(c,d,(t-.50)*4.0);
    return mix(d,e,(t-.75)*4.0);
  }
  void main() {
    vec3 p = position;
    float n = noise(p.xz * .237 + p.y * .003);
    float n2 = noise(p.zx * .149 + 13.18);
    p.xz += (vec2(n,n2)-.5) * uResolution * .17;
    float unfold = clamp((uReveal - n*.10) / .90, 0.0, 1.0);
    unfold = unfold * unfold * (3.0 - 2.0*unfold);
    if (uLayer != 1.0) {
      p.y *= unfold;
      p.y += (n2-.5) * uResolution*.12*unfold;
    }
    vec4 mv = modelViewMatrix * vec4(p,1.0);
    gl_Position = projectionMatrix * mv;
    float dep = max(-mv.z, 0.01);
    float worldSize = uResolution * (uLayer == 0.0 ? 2.15 : uLayer == 1.0 ? 1.26 : 1.95);
    worldSize *= .87 + n*.26;
    // Keep the point cloud legible even when an entire district fits on screen.
    float minSize = uLayer == 0.0 ? 2.10 : uLayer == 1.0 ? 1.05 : 1.72;
    gl_PointSize = clamp(worldSize * uProjectionScale / dep, minSize*uPixelRatio, 38.0*uPixelRatio);
    float fog = 1.0 - smoothstep(uFogDist*.68, uFogDist*1.75, dep)*.40;
    float revealColor = smoothstep(.12,.78,uReveal);
    float h = max(position.y,0.) / max(uMaxHeight, 1.);
    if(uLayer == 1.) {
      vColor = mix(vec3(.105,.195,.278),vec3(.230,.375,.512),n);
      vAlpha = (.17 + .13*n) * fog;
      vHalo = .05;
    } else if(uLayer == 2.) {
      // Neutral geometric context, not a second irradiance measurement.
      vColor = mix(vec3(.130,.233,.365),vec3(.350,.620,.760),.35*n + .45*sqrt(h));
      if(uHeightView > .5) vColor = mix(vColor,elevation(h),.21);
      vAlpha = (.42 + .22*n) * fog * smoothstep(.12,.75,uReveal);
      vHalo = .22;
    } else {
      vec3 color = mix(plasma(aIrr/1.2), elevation(h), uHeightView);
      float accept = uThreshold > .001 && uHeightView < .5 ? smoothstep(uThreshold-.018,uThreshold+.018,aIrr) : 1.0;
      color = mix(vec3(.15,.20,.30),color,revealColor);
      vColor = color * (.87 + .20*n) * mix(.52,1.0,accept);
      vAlpha = (.85 + .15*n) * fog * mix(.13,1.0,accept) * mix(.36,1.,revealColor);
      vHalo = .25 + .16 * clamp(aIrr,0.,1.2)/1.2;
    }
  }
`;

const pointFragment = /* glsl */`
  varying vec3 vColor;
  varying float vAlpha;
  varying float vHalo;
  void main() {
    vec2 q = gl_PointCoord*2.0 - 1.0;
    float r2 = dot(q,q);
    if(r2 > 1.0) discard;
    float core = exp(-r2*3.35);
    float halo = exp(-r2*1.40);
    float falloff = mix(core,halo,vHalo) * (1.0-smoothstep(.78,1.,r2));
    float alpha = falloff*vAlpha;
    if(alpha < .008) discard;
    vec3 color = mix(vColor,vec3(1.0,.96,.82), min(.10, vHalo * .22)*core);
    gl_FragColor = vec4(color * alpha, alpha);
  }
`;

const gridVertex = /* glsl */`
  varying vec3 vWorld;
  void main() {
    vec4 p = modelMatrix * vec4(position,1.0);
    vWorld=p.xyz;
    gl_Position = projectionMatrix * viewMatrix * p;
  }
`;
const gridFragment = /* glsl */`
  uniform float uSpacing;
  uniform vec2 uExtent;
  varying vec3 vWorld;
  float grid(float scale) {
    vec2 c = vWorld.xz / scale;
    vec2 d = abs(fract(c-.5)-.5) / max(fwidth(c),vec2(.0001));
    return 1.0 - min(min(d.x,d.y),1.0);
  }
  void main() {
    float r = length(vWorld.xz/uExtent);
    float fade = 1.0-smoothstep(.48,1.15,r);
    float minor = grid(uSpacing);
    float major = grid(uSpacing*5.0);
    float glow = exp(-r*r*3.4) * .028;
    float a = fade*(minor*.027 + major*.080) + glow;
    vec3 c = mix(vec3(.09,.18,.27),vec3(.22,.40,.51),major);
    gl_FragColor=vec4(c*a, a);
  }
`;

const blend = {
  transparent: true,
  premultipliedAlpha: true,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  depthTest: true
};
const clamp = (x,a,b) => Math.min(b,Math.max(a,x));
const smooth = t => t*t*(3-2*t);

/**
 * @param {{container:HTMLElement,onStatus?:Function}} options
 * @returns {{setCity:Function,setThreshold:Function,setView:Function,setAutoOrbit:Function,resetCamera:Function,getMaxHeight:Function,dispose:Function}}
 */
export function createScene({container,onStatus=()=>{}}) {
  if(!container) throw new Error('Gaussian canvas container not found');
  const renderer = new THREE.WebGLRenderer({alpha:true,antialias:false,powerPreference:'high-performance'});
  renderer.setClearColor(0x000000,0);
  renderer.hardPixelRatio = Math.min(window.devicePixelRatio || 1, 1.65);
  renderer.setPixelRatio(renderer.hardPixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';
  canvas.setAttribute('aria-label','Interactive Gaussian city point cloud. Drag to orbit, scroll to zoom, right-drag to pan.');
  container.appendChild(canvas);

  const scene=new THREE.Scene();
  const camera=new THREE.PerspectiveCamera(42,1,.2,20000);
  camera.position.set(1200,950,1300);
  const controls=new OrbitControls(camera,canvas);
  controls.enableDamping=true;
  controls.dampingFactor=.085;
  controls.rotateSpeed=.58;
  controls.zoomSpeed=.78;
  controls.panSpeed=.70;
  controls.maxPolarAngle=Math.PI*.492;
  controls.minPolarAngle=.05;
  controls.autoRotateSpeed=.32;
  controls.autoRotate=false;
  let width=1,height=1,cityGroup=null,materials=[],maxHeight=0;
  let extent=1000,resolution=2,fitPoints=null,homeAngle=.7;
  let cityTarget=new THREE.Vector3(), cinematic=null, revealStart=0, threshold=0, view='solar';
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let autoOrbit=!reducedMotion, lastFrame=performance.now(), animationFrame=0, isDisposed=false, dirty=true, lastReveal=-1;
  const centerOffset = () => width > 950 ? .083 : width > 720 ? .04 : 0;

  function resize() {
    width=Math.max(container.clientWidth,1);
    height=Math.max(container.clientHeight,1);
    renderer.setSize(width,height,false);
    camera.aspect=width/height;
    // Compose slightly right of centre on larger displays, leaving room for the
    // translucent information cards without reducing the canvas dimensions.
    camera.setViewOffset(width,height,-width*centerOffset(),height*(width>950?.063:width>720?.035:0),width,height);
    camera.updateProjectionMatrix();
    const projScale=height * renderer.hardPixelRatio / (2*Math.tan(camera.fov*Math.PI/360));
    for(const m of materials) m.uniforms.uProjectionScale.value=projScale;
    dirty=true;
  }
  const observer=new ResizeObserver(resize);
  observer.observe(container);
  resize();

  function createMaterial(layer) {
    const mat=new THREE.ShaderMaterial({
      ...blend,
      depthWrite: layer===0 && (view==='height'||threshold<.001),
      uniforms:{
        uLayer:{value:layer},uResolution:{value:resolution},
        uProjectionScale:{value:height*renderer.hardPixelRatio/(2*Math.tan(camera.fov*Math.PI/360))},
        uPixelRatio:{value:renderer.hardPixelRatio},uReveal:{value:0},uThreshold:{value:threshold},
        uHeightView:{value:view==='height'?1:0},uMaxHeight:{value:maxHeight},uFogDist:{value:extent*1.5}
      }, vertexShader:pointVertex,fragmentShader:pointFragment
    });
    materials.push(mat);
    return mat;
  }
  function makePoints(pos,irr,layer) {
    if(!pos.length) return;
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('aIrr',new THREE.BufferAttribute(irr,1));
    const p=new THREE.Points(g,createMaterial(layer));
    p.frustumCulled=false;
    p.renderOrder=layer===1?-2:layer===2?-1:0;
    cityGroup.add(p);
  }

  // Derive restrained, uncoloured wall hints from roof-cell discontinuities.
  // This doesn't alter or fabricate any irradiance values in the original cloud.
  function facadePoints(roof, roofCount, roofExtent, res, cellScale=1) {
    if(roofCount < 10) return null;
    const cellRes=res*cellScale, coarse=cellScale>1;
    const x0=roofExtent.minX-cellRes, z0=roofExtent.minZ-cellRes;
    const nx=Math.max(3,Math.round((roofExtent.maxX-x0)/cellRes)+3);
    const nz=Math.max(3,Math.round((roofExtent.maxZ-z0)/cellRes)+3);
    const dense=nx*nz <= 9e6;
    let cells=dense?new Float32Array(nx*nz):new Map();
    const occupied=coarse?[]:null;
    const at=(x,z)=>x>=0&&x<nx&&z>=0&&z<nz?(dense?cells[x*nz+z]:(cells.get(x*nz+z)||0)):0;
    const set=(x,z,v)=>{const k=x*nz+z;if(dense)cells[k]=v;else cells.set(k,v);};
    for(let i=0;i<roof.length;i+=3) {
      const x=Math.round((roof[i]-x0)/cellRes), z=Math.round((roof[i+2]-z0)/cellRes), h=roof[i+1];
      const previous=at(x,z);
      if(h>previous) {
        if(coarse && previous===0)occupied.push(x*nz+z);
        set(x,z,h);
      }
    }
    const dirs=[[1,0],[-1,0],[0,1],[0,-1]];
    const cap=Math.min(265000,Math.ceil(roofCount*1.05));
    // Estimate the number of context samples before emitting them. A global
    // deterministic decimator then spreads the wall hints over the entire city
    // instead of stopping at the first cap rows in file order.
    const stride=roofCount>530000 ? 2 : 1;
    const forEdges=fn=>{
      const visit=(cx,cz,x,h,z)=>{
        if(h<4) return;
        for(const [dx,dz] of dirs) {
          const neighbor=at(cx+dx,cz+dz);
          const delta=h-neighbor;
          if(delta < Math.max(res*1.5,3.5)) continue;
          const n=Math.min(24,Math.max(2,Math.ceil(delta/Math.max(7,cellRes*2.3))));
          fn(x,h,z,dx,dz,delta,n);
        }
      };
      if(coarse) {
        // Sparse published samples have random holes at the source-grid scale.
        // Visit each aggregated cell once, using the maximum measured roof
        // height; a missing coarse neighbour is a much stronger edge signal.
        for(const key of occupied) {
          const cx=Math.floor(key/nz),cz=key%nz;
          visit(cx,cz,x0+cx*cellRes,at(cx,cz),z0+cz*cellRes);
        }
      } else {
        for(let i=0;i<roof.length;i+=3*stride) {
          const x=roof[i], h=roof[i+1], z=roof[i+2];
          const cx=Math.round((x-x0)/res), cz=Math.round((z-z0)/res);
          if(h<at(cx,cz)-.5) continue;
          visit(cx,cz,x,h,z);
        }
      }
    };
    let wanted=0;
    forEdges((x,h,z,dx,dz,delta,n)=>{wanted+=n;});
    const rate=Math.min(1,cap/Math.max(wanted,1));
    const size=Math.min(cap,wanted);
    const positions=new Float32Array(size*3);
    const irrs=new Float32Array(size);
    irrs.fill(-2);
    let count=0, sampleIndex=0;
    let seed=315431;
    const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
    forEdges((x,h,z,dx,dz,delta,n)=>{
      for(let k=0;k<n && count<size;k++) {
        sampleIndex++;
        // Stratified thinning keeps cap and spacing deterministic.
        if(Math.floor(sampleIndex*rate)===Math.floor((sampleIndex-1)*rate)) continue;
        const t=(k+.25+rand()*.50)/n;
        positions[count*3]=x+dx*cellRes*.45+(rand()-.5)*cellRes*.22;
        positions[count*3+1]=h-delta*t;
        positions[count*3+2]=z+dz*cellRes*.45+(rand()-.5)*cellRes*.22;
        count++;
      }
    });
    cells=null;
    return {positions:positions.subarray(0,count*3),irrs:irrs.subarray(0,count)};
  }

  function cleanupCity() {
    if(cityGroup) {
      cityGroup.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
      scene.remove(cityGroup);
      cityGroup=null;
    }
    materials=[];
  }

  function setCity({data,meta={}}) {
    if(!(data instanceof Float32Array)||data.length<4||data.length%4!==0) throw new Error('Invalid Gaussian data: expected interleaved float32 x,y,z,irr rows');
    cleanupCity();
    const n=data.length/4;
    let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity;
    let rminX=Infinity,rminZ=Infinity,rmaxX=-Infinity,rmaxZ=-Infinity;
    let roofCount=0,groundCount=0;
    maxHeight=0;
    for(let i=0;i<data.length;i+=4) {
      const x=data[i],z=-data[i+1],y=data[i+2],irr=data[i+3];
      if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||!Number.isFinite(irr)) continue;
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z);
      if(irr>=0) {
        rminX=Math.min(rminX,x);rmaxX=Math.max(rmaxX,x);rminZ=Math.min(rminZ,z);rmaxZ=Math.max(rmaxZ,z);
        maxHeight=Math.max(maxHeight,y);roofCount++;
      } else groundCount++;
    }
    if(!roofCount && !groundCount) throw new Error('City contains no valid samples');
    if(!roofCount) {rminX=minX;rmaxX=maxX;rminZ=minZ;rmaxZ=maxZ;}
    const cx=(rminX+rmaxX)*.5,cz=(rminZ+rmaxZ)*.5;
    extent=Math.max(rmaxX-rminX,rmaxZ-rminZ,50);
    resolution=Math.max(.01,Number(meta.splat_res_m)||Math.sqrt(extent*extent/Math.max(n,1))||2);
    const roof=new Float32Array(roofCount*3), rIrr=new Float32Array(roofCount);
    const ground=new Float32Array(groundCount*3), gIrr=new Float32Array(groundCount);
    let r=0,g=0, sx=0,sz=0,sxx=0,szz=0,sxz=0;
    const fs=[];
    const fitStride=Math.max(1,Math.floor(roofCount/10000));
    for(let i=0;i<data.length;i+=4) {
      let x=data[i]-cx,z=-data[i+1]-cz,y=data[i+2],irr=data[i+3];
      if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||!Number.isFinite(irr)) continue;
      if(irr>=0) {
        roof[r*3]=x;roof[r*3+1]=y;roof[r*3+2]=z;rIrr[r]=irr;
        if(r%fitStride===0) {fs.push(x,y,z);sx+=x;sz+=z;sxx+=x*x;szz+=z*z;sxz+=x*z;}
        r++;
      } else {
        ground[g*3]=x;ground[g*3+1]=y;ground[g*3+2]=z;gIrr[g]=irr;g++;
      }
    }
    fitPoints=fs.length?new Float32Array(fs):ground;
    if(fs.length>9) {
      const len=fs.length/3;
      const vx=sxx/len-(sx/len)**2, vz=szz/len-(sz/len)**2, vzx=sxz/len-(sx/len)*(sz/len);
      const angle=.5*Math.atan2(2*vzx,vx-vz);
      const spread=Math.hypot(vx-vz,2*vzx)/Math.max(vx+vz,1);
      homeAngle=spread>.21?-angle+.34:.70;
    } else homeAngle=.70;
    cityTarget.set(0,Math.min(maxHeight*.30,extent*.085),0);
    controls.target.copy(cityTarget);
    controls.minDistance=Math.max(8,resolution*4);
    controls.maxDistance=Math.max(extent*12,1000);
    camera.near=Math.max(.15,resolution*.06);
    camera.far=Math.max(extent*30,5000);
    camera.updateProjectionMatrix();
    cityGroup=new THREE.Group();
    scene.add(cityGroup);
    const gx=Math.max(rmaxX-rminX,maxX-minX,extent*.52),gz=Math.max(rmaxZ-rminZ,maxZ-minZ,extent*.52);
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(gx*2.2,gz*2.2),new THREE.ShaderMaterial({
      ...blend,depthWrite:false,side:THREE.DoubleSide,vertexShader:gridVertex,fragmentShader:gridFragment,
      uniforms:{uSpacing:{value:Math.max(12,Math.round(extent/44/5)*5)},uExtent:{value:new THREE.Vector2(gx*.94,gz*.94)}}
    }));
    grid.rotation.x=-Math.PI*.5;grid.position.y=-Math.max(.10,resolution*.32);grid.renderOrder=-3;cityGroup.add(grid);
    makePoints(ground,gIrr,1);
    // The full ray-tracing raster can be much denser than the published
    // splat file. With sample fraction p, choose a cell containing k² source
    // pixels so the probability (1-p)^(k²) of an interior occupancy hole
    // is roughly <=3%. This affects only neutral facade hints, not the
    // measured roof/ground positions or irradiance colors.
    const fullRoofPixels=Number(meta?.engine?.roof_pixels);
    const fraction=roofCount/fullRoofPixels;
    const facadeScale=Number.isFinite(fraction) && fraction>0 && fraction<.70
      ? clamp(Math.ceil(Math.sqrt(Math.log(.03)/Math.log(1-fraction))),2,6)
      : 1;
    const walls=facadePoints(roof,roofCount,{minX:rminX-cx,maxX:rmaxX-cx,minZ:rminZ-cz,maxZ:rmaxZ-cz},resolution,facadeScale);
    if(walls) makePoints(walls.positions,walls.irrs,2);
    makePoints(roof,rIrr,0);
    revealStart=performance.now();
    resetCamera(!reducedMotion);
  }

  function fitDistance(az,el) {
    if(!fitPoints?.length) return extent*1.45;
    const sn=Math.sin(az),cs=Math.cos(az),se=Math.sin(el),ce=Math.cos(el);
    const tan=Math.tan(camera.fov*Math.PI/360);
    const xCoverage=width>950?.68:width>720?.80:.90;
    const yCoverage=width>720?.70:.66;
    const tanX=tan*camera.aspect*xCoverage, tanY=tan*yCoverage;
    let d=0;
    const stride=Math.max(3,Math.floor(fitPoints.length/30000/3)*3);
    for(let i=0;i<fitPoints.length;i+=stride) {
      const x=fitPoints[i],y=fitPoints[i+1]-cityTarget.y,z=fitPoints[i+2];
      const dep=x*sn*ce+y*se+z*cs*ce;
      const right=x*cs-z*sn;
      const up=-x*sn*se+y*ce-z*cs*se;
      d=Math.max(d,dep+Math.abs(right)/tanX,dep+Math.abs(up)/tanY);
    }
    return Math.max(d*.98,extent*.6);
  }

  function positionCamera(az,el,d) {
    camera.position.set(cityTarget.x+Math.sin(az)*Math.cos(el)*d,cityTarget.y+Math.sin(el)*d,cityTarget.z+Math.cos(az)*Math.cos(el)*d);
    camera.lookAt(cityTarget);
    controls.target.copy(cityTarget);
  }
  function resetCamera(animate=true) {
    if(!cityGroup) return;
    const startAngle=homeAngle-.36,endAngle=homeAngle;
    const startEl=Math.PI*.338,endEl=Math.PI*.0889;
    const startDistance=fitDistance(startAngle,startEl)*1.05,endDistance=fitDistance(endAngle,endEl)*(width>950?.84:width>720?.92:1);
    if(animate && !reducedMotion) {
      cinematic={start:performance.now(),startAngle,endAngle,startEl,endEl,startDistance,endDistance};
      controls.autoRotate=false;
      positionCamera(startAngle,startEl,startDistance);
    } else {
      cinematic=null;
      positionCamera(endAngle,endEl,endDistance);
      controls.autoRotate=autoOrbit;
    }
    controls.update();
    dirty=true;
  }
  function setAutoOrbit(v) {
    autoOrbit=Boolean(v);
    if(!autoOrbit)cinematic=null;
    controls.autoRotate=autoOrbit&&!cinematic;
    dirty=true;
  }
  function setThreshold(v) {
    threshold=clamp(Number(v)||0,0,1.2);
    dirty=true;
    for(const m of materials) if(m.uniforms.uThreshold) {
      m.uniforms.uThreshold.value=threshold;
      if(m.uniforms.uLayer.value===0)m.depthWrite=view==='height'||threshold<.001;
    }
  }
  function setView(v) {
    view=v==='height'?'height':'solar';
    dirty=true;
    for(const m of materials) if(m.uniforms.uHeightView){
      m.uniforms.uHeightView.value=view==='height'?1:0;
      if(m.uniforms.uLayer.value===0)m.depthWrite=view==='height'||threshold<.001;
    }
  }
  controls.addEventListener('change',()=>{dirty=true;});
  controls.addEventListener('start',()=>{
    cinematic=null;controls.autoRotate=false;autoOrbit=false;
    onStatus({type:'interaction',autoOrbit:false});
  });
  function frame(now) {
    if(isDisposed) return;
    animationFrame=requestAnimationFrame(frame);
    const dt=clamp((now-lastFrame)/1000,.001,.1);lastFrame=now;
    if(cinematic){
      dirty=true;
      const c=cinematic,t=clamp((now-c.start)/4300,0,1),e=smooth(t);
      const az=THREE.MathUtils.lerp(c.startAngle,c.endAngle,e),el=THREE.MathUtils.lerp(c.startEl,c.endEl,e);
      const d=THREE.MathUtils.lerp(c.startDistance,c.endDistance,e);
      positionCamera(az,el,d);
      controls.update(dt);
      if(t===1) {cinematic=null;controls.autoRotate=autoOrbit;}
    } else controls.update(dt);
    const reveal=reducedMotion?1:clamp((now-revealStart)/2500,0,1);
    if(reveal!==lastReveal){dirty=true;lastReveal=reveal;}
    if(dirty){
      const dist=camera.position.distanceTo(controls.target);
      for(const m of materials) if(m.uniforms.uReveal){m.uniforms.uReveal.value=reveal;m.uniforms.uFogDist.value=dist;}
      renderer.render(scene,camera);
      dirty=false;
    }
  }
  animationFrame=requestAnimationFrame(frame);
  function dispose() {
    isDisposed=true;cancelAnimationFrame(animationFrame);observer.disconnect();cleanupCity();controls.dispose();renderer.dispose();canvas.remove();
  }
  return {setCity,setThreshold,setView,setAutoOrbit,resetCamera,getMaxHeight:()=>maxHeight,dispose};
}
