import {bay,previewDepth,metricDepth,makeScene,clamp} from './scene.js';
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
  const f=Math.min(1.7*Math.max(1,frameAspect),1.7*Math.max(1,1/frameAspect)*aspect)*.93;
  return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,-1.002,-1,0,0,-.10,0]);
}
const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false});
let renderer,worker,watchdog,session,space,layer,aspect=1,dirty=true,lastTime=0;
let pos=[0,0,0],yaw=0,pitch=0,anchor=null,snap=false,resetHeld=false;
const keys=new Set();
function reset(){
  pos=[0,0,0];yaw=0;pitch=0;anchor=null;snap=false;resetHeld=false;dirty=true;
}
function stopWorker(){clearTimeout(watchdog);worker?.terminate();worker=null}
function install(source,depth){
  renderer.setScene(makeScene(source,depth));aspect=source.width/source.height;dirty=true;
  $('count').textContent=renderer.count.toLocaleString('pl-PL')+' splatów';
}
function demo(){
  generation++;stopWorker();const src=bay();install(src,src.depth);reset();
  $('scene').textContent='Zatoka · demo';status.textContent='Demonstracja gotowa do zwiedzania.';
}
let generation=0;
async function load(file){
  if(!file)return;
  const id=++generation;stopWorker();status.textContent='Odczytywanie zdjęcia…';
  let bitmap;
  try{
    bitmap=await createImageBitmap(file);
    if(id!==generation)return;
    const scale=Math.min(1,360/Math.max(bitmap.width,bitmap.height));
    const surface=document.createElement('canvas');
    const width=surface.width=Math.max(1,Math.round(bitmap.width*scale));
    const height=surface.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=surface.getContext('2d');ctx.drawImage(bitmap,0,0,width,height);
    const pixels=ctx.getImageData(0,0,width,height).data,src={width,height,pixels};
    install(src,previewDepth(src));reset();$('scene').textContent=file.name;
    status.textContent='Szybki podgląd gotowy. Uruchamianie modelu głębi…';
    function failed(reason){
      if(id!==generation)return;
      stopWorker();status.textContent='Dostępny szybki podgląd. Model głębi: '+reason;
    }
    try{
      worker=new Worker(new URL('./depth-worker.js',import.meta.url),{type:'module'});
      worker.onerror=e=>failed(e.message||'błąd uruchamiania');
      const armTimer=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>failed('przekroczono czas oczekiwania.'),240000)};
      worker.onmessage=({data})=>{
        if(id!==generation)return;
        if(data.error){failed(data.error);return}
        if(data.map){
          if(data.map.length!==width*height){failed('nieprawidłowy rozmiar mapy.');return}
          install(src,metricDepth(data.map));stopWorker();status.textContent='Scena gotowa. Głębię wyznaczył model AI.';
        }else if(data.status){status.textContent=data.status;armTimer()}
      };
      armTimer();worker.postMessage(src);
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
  requestAnimationFrame(desktop);if(session)return;
  const dt=Math.min(.05,(t-lastTime)/1000);lastTime=t;
  move(+(keys.has('d')||keys.has('arrowright'))-+(keys.has('a')||keys.has('arrowleft')),
    +(keys.has('s')||keys.has('arrowdown'))-+(keys.has('w')||keys.has('arrowup')),yaw,dt);
  const ratio=Math.min(1.5,devicePixelRatio),w=Math.max(1,Math.round(canvas.clientWidth*ratio)),h=Math.max(1,Math.round(canvas.clientHeight*ratio));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;dirty=true}
  if(!dirty)return;dirty=false;
  const c=Math.cos(pitch),s=Math.sin(pitch),tilt=new Float32Array([1,0,0,0,0,c,-s,0,0,s,c,0,0,0,0,1]);
  const view=multiply(tilt,multiply(yawMatrix(-yaw),yawMatrix(0,-pos[0],0,-pos[2])));
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.clear(gl.COLOR_BUFFER_BIT);renderer.sort(view);
  renderer.draw(view,perspective(w/h,aspect),0,0,w,h);
}

async function support(){
  try{
    const ok=!!navigator.xr&&await navigator.xr.isSessionSupported('immersive-vr');
    vr.disabled=!ok;$('xrHint').textContent=ok?'':'Tryb VR otworzysz w przeglądarce gogli przez HTTPS.';
  }catch(e){vr.disabled=true;$('xrHint').textContent=e.message}
}
function stick(value){return Math.abs(value||0)<.16?0:value}
function xrFrame(t,frame){
  session.requestAnimationFrame(xrFrame);
  const pose=frame.getViewerPose(space);if(!pose)return;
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
    active.addEventListener('end',()=>{session=null;layer=null;reset();support()},{once:true});
    await gl.makeXRCompatible();
    space=await active.requestReferenceSpace('local');
    space.addEventListener('reset',()=>{anchor=null});
    layer=new XRWebGLLayer(active,gl,{antialias:false,depth:false,stencil:false,framebufferScaleFactor:.8});
    active.updateRenderState({baseLayer:layer,depthNear:.08,depthFar:40});
    reset();keys.clear();session=active;active.requestAnimationFrame(xrFrame);
  }catch(e){if(active)await active.end().catch(()=>{});await support();$('xrHint').textContent='Nie udało się włączyć VR. '+e.message}
}
function start(){
  if(!gl)throw Error('Urządzenie wymaga obsługi WebGL 2.');
  renderer=new Renderer(gl);demo();support();
  $('pick').onclick=()=>$('file').click();$('file').onchange=e=>{load(e.target.files[0]);e.target.value=''};
  $('demo').onclick=demo;$('reset').onclick=reset;vr.onclick=enter;
  canvas.onpointerdown=e=>{canvas.focus();canvas.setPointerCapture(e.pointerId)};
  canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId)){yaw-=e.movementX*.004;pitch=clamp(pitch-e.movementY*.004,-1.4,1.4);dirty=true}};
  window.onkeydown=e=>{const k=e.key.toLowerCase();if(['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright'].includes(k)){keys.add(k);e.preventDefault()}};
  window.onkeyup=e=>keys.delete(e.key.toLowerCase());window.onblur=()=>keys.clear();
  canvas.ondragover=e=>e.preventDefault();canvas.ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0])};
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();status.textContent='Utracono połączenie z GPU. Odśwież stronę, aby ponownie otworzyć scenę.'});
  requestAnimationFrame(desktop);
}
try{start()}catch(e){status.textContent=e.message;$('pick').disabled=true;$('demo').disabled=true}
