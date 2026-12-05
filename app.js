import {alignDepth,previewDepth,makeScene,clamp} from './scene.js';
import {Renderer} from './renderer.js';
const $=id=>document.getElementById(id);
const canvas=$('screen'),status=$('status'),vr=$('vr');
const matrix=()=>new Float32Array(16);
function yawMatrix(yaw,x=0,y=0,z=0){
  const c=Math.cos(yaw),s=Math.sin(yaw);
  return new Float32Array([c,0,-s,0,0,1,0,0,s,0,c,0,x,y,z,1]);
}
function multiply(a,b){
  const out=matrix();
  for(let col=0;col<4;col++)for(let row=0;row<4;row++)
    for(let k=0;k<4;k++)out[4*col+row]+=a[4*k+row]*b[4*col+k];
  return out;
}
function perspective(aspect,frameAspect){
  const f=Math.min(2*focalRatio*Math.max(1,frameAspect),2*focalRatio*Math.max(1,1/frameAspect)*aspect)*.93;
  return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,-1.00005,-1,0,0,-.10,0]);
}
const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false});
let renderer,worker,watchdog,session,space,layer,aspect=1,dirty=true,lastTime=0;
let pos=[0,0,0],yaw=0,pitch=0,anchor=null,snap=false,resetHeld=false;
const keys=new Set();
function reset(){
  pos=[0,0,0];yaw=0;pitch=0;anchor=null;snap=false;resetHeld=false;dirty=true;
}
function stopWorker(){clearTimeout(watchdog);worker?.terminate();worker=null}
function resized(image,longSide,budget=Infinity){
  const scale=Math.min(1,longSide/Math.max(image.width,image.height),Math.sqrt(budget/(image.width*image.height)));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
  const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(image,0,0,canvas.width,canvas.height);
  return canvas;
}
function raster(surface){
  const {width,height}=surface;
  return {width,height,pixels:surface.getContext('2d').getImageData(0,0,width,height).data};
}
function prepare(bitmap){
  const photo=resized(bitmap,2048),source=raster(resized(photo,768,246000));
  return {...source,photo};
}
let focusDistance=3,focalRatio=.85,generation=0,pendingDepth=null;
function install(source,depth){
  renderer.setScene(makeScene(source,depth),source.photo);focalRatio=.85;
  focusDistance=depth[Math.floor(source.height/2)*source.width+Math.floor(source.width/2)];
  aspect=source.width/source.height;dirty=true;
  $('count').textContent=renderer.count.toLocaleString('pl-PL')+' splatów';
}
async function fetchImage(path){
  const response=await fetch(path);
  if(!response.ok)throw Error('HTTP '+response.status);
  return createImageBitmap(await response.blob());
}
async function demo(){
  const id=++generation;pendingDepth=null;stopWorker();
  try{
    const [image,map]=await Promise.all([fetchImage('media/apollo.jpg'),fetchImage('media/apollo-depth.png')]);
    try{
      if(id!==generation)return;
      const src=prepare(image),raw=raster(resized(map,768));
      const values=new Uint8Array(raw.width*raw.height);
      for(let i=0;i<values.length;i++)values[i]=raw.pixels[i*4];
      install(src,alignDepth(src,values,raw.width,raw.height));reset();
      $('scene').textContent='Apollo 11 · NASA';status.textContent='Demonstracja gotowa. Przeciągnij kadr, żeby wychylić kamerę.';
    }finally{image.close();map.close()}
  }catch(e){if(id===generation)status.textContent='Błąd demonstracji. Możesz otworzyć własne zdjęcie. '+e.message}
}
async function volumeDemo(){
  const id=++generation;pendingDepth=null;stopWorker();
  status.textContent='Wczytywanie rekonstrukcji Apollo 11…';
  try{
    const response=await fetch('media/apollo-3dgs.ply.gz');
    if(!response.ok)throw Error('HTTP '+response.status);
    const packed=await response.blob(),magic=new Uint8Array(await packed.slice(0,2).arrayBuffer());
    const ply=magic[0]===31&&magic[1]===139
      ?await new Response(packed.stream().pipeThrough(new DecompressionStream('gzip'))).blob():packed;
    if(id!==generation)return;
    const image=await fetchImage('media/apollo.jpg').catch(()=>null);
    try{
      if(id===generation)openVolume(ply,id,'Apollo 11 · 3DGS',image?resized(image,2048):null);
    }finally{image?.close()}
  }catch(e){if(id===generation)status.textContent='Nie udało się otworzyć demonstracji 3DGS. '+e.message}
}
function openVolume(file,id,title=file.name,reference=null,delivery=null){
  status.textContent='Odczytywanie geometrii 3DGS…';
  worker=new Worker(new URL('./ply-worker.js',import.meta.url),{type:'module'});
  function failed(reason){if(id===generation){stopWorker();status.textContent='Nie udało się otworzyć sceny. '+reason;delivery?.(false)}}
  worker.onerror=e=>failed(e.message);
  worker.onmessage=({data})=>{
    if(id!==generation)return;
    if(data.error){failed(data.error);return}
    const display=()=>{try{
      const matched=reference&&Math.abs((reference.width/reference.height)/(data.width/data.height)-1)<.01;
      renderer.setScene(data,null,matched?reference:null);focalRatio=data.focal/Math.max(data.width,data.height);
      aspect=data.width/data.height;focusDistance=data.focus;reset();
      $('scene').textContent=title;$('count').textContent=renderer.count.toLocaleString('pl-PL')+' splatów';
      status.textContent='Scena 3DGS gotowa do zwiedzania.';stopWorker();if(delivery){delivery(true);support()}
    }catch(e){failed(e.message)}};
    if(delivery&&session){pendingDepth=display;stopWorker()}
    else display();
  };
  worker.postMessage(file);
}
async function load(file){
  if(!file)return;
  const id=++generation;pendingDepth=null;stopWorker();status.textContent='Odczytywanie zdjęcia…';
  let bitmap;
  try{
    if(/\.ply$/i.test(file.name)){openVolume(file,id);return}
    bitmap=await createImageBitmap(file);
    if(id!==generation)return;
    const src=prepare(bitmap),input=raster(resized(src.photo,1152,1000000));
    install(src,previewDepth(src));reset();$('scene').textContent=file.name;
    status.textContent='Szybki podgląd gotowy. Uruchamianie modelu głębi…';
    if(!$('studioMode').hidden&&$('sharpMode').checked){
      status.textContent='Komputer przelicza zdjęcie w SHARP. Pierwsze uruchomienie pobiera wagi modelu.';
      try{
        const response=await fetch('/api/reconstruct',{method:'POST',body:file});
        if(!response.ok)throw Error(await response.json());
        const ply=await response.blob();
        if(id===generation)openVolume(ply,id,file.name,src.photo);
      }catch(e){if(id===generation)status.textContent='Szybki podgląd gotowy. '+e.message}
      return;
    }
    let hasModelDepth=false;
    function failed(reason){
      if(id!==generation)return;
      stopWorker();status.textContent=(hasModelDepth?'Zachowano pierwszą mapę głębi. ':'Dostępny szybki podgląd. ')+reason;
    }
    try{
      worker=new Worker(new URL('./depth-worker.js',import.meta.url),{type:'module'});
      worker.onerror=e=>failed(e.message||'błąd uruchamiania');
      const armTimer=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>failed('przekroczono czas oczekiwania.'),240000)};
      worker.onmessage=({data})=>{
        if(id!==generation)return;
        if(data.error){failed(data.error);return}
        if(data.map){
          if(!Number.isInteger(data.width)||!Number.isInteger(data.height)||data.map.length!==data.width*data.height){
            failed('Nieprawidłowy rozmiar mapy.');return;
          }
          const apply=()=>{
            if(id!==generation)return;
            install(src,alignDepth(src,data.map,data.width,data.height));
            status.textContent=data.final?'Scena gotowa. Głębię wyznaczył model AI.':'Pierwsza mapa głębi gotowa do VR.';
          };
          hasModelDepth=true;
          if(session){pendingDepth=apply;status.textContent='Mapa gotowa. Scena zaktualizuje się po wyjściu z VR.'}
          else apply();
          if(data.final)stopWorker();else armTimer();
        }else if(data.status){status.textContent=data.status;armTimer()}
      };
      armTimer();worker.postMessage(input,[input.pixels.buffer]);
    }catch(e){failed(e.message)}
  }catch(e){if(id===generation)status.textContent='Nie udało się otworzyć zdjęcia. Wybierz plik JPG, PNG lub WebP. '+e.message}
  finally{bitmap?.close()}
}

function move(x,z,heading,dt){
  if(!x&&!z)return;
  const c=Math.cos(heading),s=Math.sin(heading),v=1.35*dt/Math.max(1,Math.hypot(x,z));
  pos[0]=clamp(pos[0]+(c*x+s*z)*v,-9,9);pos[2]=clamp(pos[2]+(-s*x+c*z)*v,-12,6);dirty=true;
}
function desktop(t){
  requestAnimationFrame(desktop);if(session||!renderer.data)return;
  const dt=Math.min(.05,(t-lastTime)/1000);lastTime=t;
  move(+(keys.has('d')||keys.has('arrowright'))-+(keys.has('a')||keys.has('arrowleft')),
    +(keys.has('s')||keys.has('arrowdown'))-+(keys.has('w')||keys.has('arrowup')),yaw,dt);
  const ratio=Math.min(1.5,devicePixelRatio),w=Math.max(1,Math.round(canvas.clientWidth*ratio)),h=Math.max(1,Math.round(canvas.clientHeight*ratio));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;dirty=true}
  if(!dirty)return;dirty=false;
  const c=Math.cos(pitch),s=Math.sin(pitch),tilt=new Float32Array([1,0,0,0,0,c,-s,0,0,s,c,0,0,0,0,1]);
  const view=multiply(tilt,multiply(yawMatrix(-yaw),yawMatrix(0,-pos[0],-pos[1],-pos[2])));
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.clear(gl.COLOR_BUFFER_BIT);renderer.sort(view);
  renderer.draw(view,perspective(w/h,aspect),0,0,w,h);
}

async function support(){
  try{
    const ok=!!navigator.xr&&await navigator.xr.isSessionSupported('immersive-vr');
    const waiting=!$('roomStatus').hidden&&!renderer?.data;
    vr.disabled=!ok||waiting;$('xrHint').textContent=ok?(waiting?'Tryb VR będzie dostępny po odebraniu sceny.':''):'Tryb VR otworzysz w przeglądarce gogli przez HTTPS.';
  }catch(e){vr.disabled=true;$('xrHint').textContent=e.message}
}
function stick(value){return Math.abs(value||0)<.16?0:value}
// Keep both eyes at the same scale. Recover resolution slowly after a spell
// of missed frames to avoid oscillating during head movement.
let dynamicViewport=false,viewportScale=.9,sampleFrames=0,lateFrames=0,stableWindows=0;
function scaleViews(views,elapsed){
  if(!dynamicViewport)return;
  const hz=session.frameRate;
  if(hz>0&&elapsed>0&&elapsed<250){
    sampleFrames++;
    if(elapsed>1450/hz)lateFrames++;
    if(sampleFrames>=45){
      if(lateFrames>=5){viewportScale=Math.max(.68,viewportScale-.08);stableWindows=0}
      else if(lateFrames<=1){
        if(++stableWindows>=3){viewportScale=Math.min(1,viewportScale+.04);stableWindows=0}
      }else stableWindows=0;
      sampleFrames=0;lateFrames=0;
    }
  }
  let scale=viewportScale;
  for(const eye of views)if(eye.recommendedViewportScale>0)scale=Math.min(scale,eye.recommendedViewportScale);
  for(const eye of views)eye.requestViewportScale(scale);
}
function xrFrame(t,frame){
  session.requestAnimationFrame(xrFrame);
  const pose=frame.getViewerPose(space);if(!pose||!renderer.data)return;
  scaleViews(pose.views,t-lastTime);
  const dt=Math.max(0,Math.min(.05,(t-lastTime)/1000));lastTime=t;
  const m=pose.transform.matrix,heading=Math.atan2(m[8],m[10]);
  let turn=0,forward=0,strafe=0,home=false;
  for(const input of session.inputSources){
    const g=input.gamepad;if(!g)continue;
    const i=g.axes.length>=4?2:0;
    if(input.handedness==='left'){strafe=stick(g.axes[i]);forward=stick(g.axes[i+1])}
    if(input.handedness==='right'){turn=g.axes[i]||0;home=!!g.buttons[4]?.pressed}
  }
  if(!anchor||(home&&!resetHeld)){anchor=[m[12],m[13],m[14]];pos=[0,0,0];yaw=-heading}
  resetHeld=home;
  if(!snap&&Math.abs(turn)>.68){
    // Pivot around the current headset position, including room-scale motion.
    const dx=m[12]-anchor[0],dz=m[14]-anchor[2],next=yaw-Math.sign(turn)*Math.PI/6;
    pos[0]+=(Math.cos(yaw)-Math.cos(next))*dx+(Math.sin(yaw)-Math.sin(next))*dz;
    pos[2]+=(Math.sin(next)-Math.sin(yaw))*dx+(Math.cos(yaw)-Math.cos(next))*dz;
    yaw=next;snap=true;
  }
  if(Math.abs(turn)<.32)snap=false;
  move(strafe,forward,heading+yaw,dt);
  const rig=multiply(yawMatrix(0,...anchor),multiply(yawMatrix(-yaw),yawMatrix(0,-pos[0],-pos[1],-pos[2])));
  gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);gl.clear(gl.COLOR_BUFFER_BIT);
  renderer.sort(multiply(pose.transform.inverse.matrix,rig));
  for(const eye of pose.views){
    const vp=layer.getViewport(eye);renderer.draw(multiply(eye.transform.inverse.matrix,rig),eye.projectionMatrix,vp.x,vp.y,vp.width,vp.height);
  }
}
async function enter(){
  vr.disabled=true;
  let active;
  try{
    active=await navigator.xr.requestSession('immersive-vr');
    active.addEventListener('end',()=>{session=null;layer=null;reset();if(pendingDepth){pendingDepth();pendingDepth=null}support()},{once:true});
    await gl.makeXRCompatible();
    space=await active.requestReferenceSpace('local');
    space.addEventListener('reset',()=>{anchor=null});
    dynamicViewport=typeof globalThis.XRView?.prototype.requestViewportScale==='function';
    viewportScale=.9;sampleFrames=0;lateFrames=0;stableWindows=0;
    layer=new XRWebGLLayer(active,gl,{antialias:false,depth:false,stencil:false,framebufferScaleFactor:dynamicViewport?1:.8});
    active.updateRenderState({baseLayer:layer,depthNear:.08,depthFar:2000});
    reset();keys.clear();session=active;active.requestAnimationFrame(xrFrame);
  }catch(e){if(active)await active.end().catch(()=>{});await support();$('xrHint').textContent='Nie udało się włączyć VR. '+e.message}
}
function receiveScenes(token){
  const headers={'X-Splatted-Key':'Bearer '+token},label=$('roomStatus');
  label.hidden=false;
  let received=null;
  async function get(path){
    const r=await fetch('/api/room'+path,{headers,cache:'no-store'});
    if(!r.ok)throw Error(r.status===403?'Link odbiornika wygasł. Otwórz nowy link ze studia.':'Połączenie przerwane. Ponawiam odbiór…');
    return r;
  }
  async function poll(){
    try{
      const state=await (await get('')).json();
      label.textContent=({idle:'Połączono. Czekam na zdjęcie.',processing:'Studio przelicza nowe zdjęcie…',ready:'Połączono ze studiem.',error:state.error}[state.state]);
      if(state.scene&&state.scene!==received){
        if(session){label.textContent='Nowa scena gotowa. Wyjdź z VR, aby ją odebrać.';return}
        const before=generation;
        label.textContent='Pobieranie sceny i detali zdjęcia…';
        const [volume,photo]=await Promise.all(['volume','photo'].map(async name=>(await get('/'+state.scene+'/'+name)).blob()));
        const bitmap=await createImageBitmap(photo);
        try{
          if(generation!==before||session)return;
          const ref=resized(bitmap,2048),id=++generation;
          pendingDepth=null;stopWorker();received=state.scene;
          openVolume(volume,id,'Zdjęcie ze studia · 3DGS',ref,ok=>{if(!ok)received=null});
        }finally{bitmap.close()}
      }
    }catch(e){label.textContent=e.message}
    finally{setTimeout(poll,3000)}
  }
  poll();
}
function start(){
  if(!gl)throw Error('Urządzenie wymaga obsługi WebGL 2.');
  renderer=new Renderer(gl);
  const pairing=new URLSearchParams(location.hash.slice(1)).get('receive');
  if(pairing){
    sessionStorage.setItem('splatted.receiver',pairing);history.replaceState(null,'',location.pathname);
  }
  const receiver=sessionStorage.getItem('splatted.receiver');
  if(receiver){
    $('scene').textContent='Odbiornik Quest';status.textContent='Czekam na scenę ze studia.';
    receiveScenes(receiver);
  }else if(location.hash==='#3dgs')volumeDemo();else demo();
  support();
  if(['localhost','127.0.0.1'].includes(location.hostname)){
    fetch('/api/studio').then(r=>r.ok?r.json():null).then(info=>{if(info?.sharp)$('studioMode').hidden=false}).catch(()=>{});
  }
  $('pick').onclick=()=>$('file').click();$('file').onchange=e=>{load(e.target.files[0]);e.target.value=''};
  $('demo').onclick=demo;$('volumeDemo').onclick=volumeDemo;$('reset').onclick=reset;vr.onclick=enter;
  $('parallax').oninput=e=>{
    const value=Number(e.target.value);
    renderer.parallax=value/100;
    $('gain').value=value+'%';e.target.setAttribute('aria-valuetext',value+'%');dirty=true;
  };
  canvas.onpointerdown=e=>{canvas.focus();canvas.setPointerCapture(e.pointerId)};
  canvas.onpointermove=e=>{
    if(!canvas.hasPointerCapture(e.pointerId))return;
    const offset=()=>[Math.sin(yaw)*Math.cos(pitch),-Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)];
    const before=offset();
    const sensitivity=.0018*renderer.parallax;
    yaw=clamp(yaw-e.movementX*sensitivity,-.52,.52);pitch=clamp(pitch-e.movementY*sensitivity,-.36,.36);
    const after=offset();
    for(let i=0;i<3;i++)pos[i]+=(after[i]-before[i])*focusDistance/renderer.parallax;
    dirty=true;
  };
  window.onkeydown=e=>{if(e.target===$('parallax'))return;const k=e.key.toLowerCase();if(['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright'].includes(k)){keys.add(k);e.preventDefault()}};
  window.onkeyup=e=>keys.delete(e.key.toLowerCase());window.onblur=()=>keys.clear();
  canvas.ondragover=e=>e.preventDefault();canvas.ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0])};
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();status.textContent='Utracono połączenie z GPU. Odśwież stronę, aby ponownie otworzyć scenę.'});
  requestAnimationFrame(desktop);
}
try{start()}catch(e){status.textContent=e.message;$('pick').disabled=true;$('demo').disabled=true}
