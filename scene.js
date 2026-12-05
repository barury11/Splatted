// One record per Gaussian: world-space centre, standard deviations, sRGB.
export const STRIDE = 9;
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mix = (a,b,t) => a.map((v,i)=>v+(b[i]-v)*t);

export function bay() {
  const width=360, height=240, pixels=new Uint8ClampedArray(width*height*4), depth=new Float32Array(width*height);
  const peaks=(x,f)=>Math.sin(x*f)*.047+Math.sin(x*f*2.7+.3)*.024+Math.cos(x*f*6.2)*.009;
  const trees=Array.from({length:115},(_,i)=>{
    const x=(i+.5*Math.sin(i*12.23))/114;
    return {x,base:.78+.08*Math.sin(7*x)-.18*x,h:.04+.12*(.5+.5*Math.cos(i*15.3))};
  });
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const u=x/width,v=y/height,k=y*width+x;
    let c=mix([68,96,116],[255,182,132],Math.min(1,v*1.8)),d=11;
    if(Math.hypot((u-.68)*1.5,v-.35)<.085)c=[255,225,164];
    if(v>.44+peaks(u,10)){c=[156,124,145];d=8.5}
    if(v>.52+peaks(u+.31,9)){c=[105,102,128];d=7}
    if(v>.59+peaks(u+.7,13)){c=[67,87,98];d=5.8}
    if(v>.655){const t=(v-.655)/.345;d=5.3/(1+2*t);c=mix([209,158,138],[53,94,100],t);
      const glint=Math.max(0,1-Math.abs(u-.68)/(.05+t*.3))*(.5+.5*Math.sin(y*2+Math.sin(x*.31)))*.65;c=mix(c,[254,211,149],glint)}
    const coast=.78+.08*Math.sin(7*u)-.18*u;
    if(v>coast&&u<.57-.14*(v-.7)){c=[42,62,61];d=3.0-.65*(v-coast)}
    for(let i=Math.max(0,Math.floor(u*114)-4);i<=Math.min(114,Math.ceil(u*114)+4);i++){
      const t=trees[i];if(t.x>.54)continue;
      const level=(t.base-v)/t.h;
      if(level>0&&level<1&&Math.abs(u-t.x)<(1-level)*t.h*.19*(.72+.28*Math.cos(level*21))){c=[36+i%8,55+i%9,55+i%6];d=2.8+.28*t.x;break}
    }
    const grain=1.6*Math.sin(x*52.7+y*13.4);
    for(let j=0;j<3;j++)pixels[4*k+j]=c[j]+grain;
    pixels[4*k+3]=255;depth[k]=d;
  }
  return {width,height,pixels,depth};
}

export function previewDepth({width,height,pixels}){
  const depths=new Float32Array(width*height);
  for(let i=0;i<depths.length;i++){
    const y=Math.floor(i/width)/Math.max(1,height-1),k=4*i;
    const warmth=(pixels[k]-pixels[k+2])/255;
    depths[i]=1/(.14+.27*y*y+.025*warmth);
  }
  return depths;
}

export function metricDepth(map){
  const sorted=Uint8Array.from(map).sort();
  const low=sorted[Math.floor(sorted.length*.02)],high=sorted[Math.floor(sorted.length*.98)];
  return Float32Array.from(map,v=>1/(.13+.48*clamp((v-low)/Math.max(1,high-low),0,1)));
}

export function makeScene({width,height,pixels},depth){
  const f=Math.max(width,height)*.85, data=[];
  function append(x,y,z,index,scale){
    const k=4*index, s=z/f*scale;
    data.push((x+.5-width/2)*z/f,(height/2-y-.5)*z/f,-z,s,s,.55*s,pixels[k]/255,pixels[k+1]/255,pixels[k+2]/255);
  }
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x,z=depth[i];
    if(pixels[4*i+3]<128)continue;
    append(x,y,z,i,.76);
    // Seed a narrow strip of background behind a closer silhouette.
    for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const nx=x+dx,ny=y+dy;if(nx<0||nx>=width||ny<0||ny>=height)continue;
      if(z>depth[ny*width+nx]*1.18){
        for(let k=1;k<=5;k+=2)append(x+dx*k,y+dy*k,z*1.002,i,1.08);
      }
    }
  }
  return new Float32Array(data);
}
