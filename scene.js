export const STRIDE=8;
export const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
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
  const sorted=Float32Array.from(map).sort();
  const low=sorted[Math.floor(sorted.length*.02)],high=sorted[Math.floor(sorted.length*.98)];
  return Float32Array.from(map,v=>1/(.13+.48*clamp((v-low)/Math.max(.000001,high-low),0,1)));
}

// Extrapolate the far surface behind a silhouette. Keep propagation bounded so
// a distant window cannot replace an entire room. Carry a source coordinate,
// then sample farther into the visible background for texture behind the edge.
export function hiddenLayer(width,height,pixels,depth){
  const n=width*height,origin=new Int32Array(n).fill(-1),distance=new Uint8Array(n);
  const queue=new Int32Array(n),color=new Uint8Array(n*4),z=new Float32Array(n);
  const offsets=[[-3,0],[3,0],[0,-3],[0,3]];
  let head=0,tail=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x;
    if(pixels[4*i+3]<128)continue;
    let far=depth[i]*1.12;
    for(const [dx,dy] of offsets){
      const nx=x+dx,ny=y+dy;if(nx<0||nx>=width||ny<0||ny>=height)continue;
      const j=ny*width+nx;
      if(pixels[4*j+3]>=128&&depth[j]>far){origin[i]=j;far=depth[j]}
    }
    if(origin[i]>=0)queue[tail++]=i;
  }
  const reach=clamp(Math.round(Math.min(width,height)*.105),5,40);
  while(head<tail){
    const i=queue[head++],o=origin[i],x=i%width,y=Math.floor(i/width),ox=o%width,oy=Math.floor(o/width);
    const tx=clamp(2*ox-x,0,width-1),ty=clamp(2*oy-y,0,height-1),t=ty*width+tx;
    const source=pixels[4*t+3]>=128&&Math.abs(depth[t]-depth[o])<.13*depth[o]?t:o;
    color.set(pixels.subarray(4*source,4*source+4),4*i);z[i]=depth[o]*1.004;
    if(distance[i]>=reach)continue;
    for(const j of [x>0?i-1:-1,x+1<width?i+1:-1,i-width,i+width]){
      if(j<0||j>=n||origin[j]>=0||pixels[4*j+3]<128||depth[j]*1.08>=depth[o])continue;
      origin[j]=o;distance[j]=distance[i]+1;queue[tail++]=j;
    }
  }
  return {z,color,count:tail};
}

function derivative(before,here,after){
  const left=here-before,right=after-here;
  // A one-sided derivative avoids tilting a foreground splat across a depth step.
  if(Math.abs(left)>2*Math.abs(right))return right;
  if(Math.abs(right)>2*Math.abs(left))return left;
  return (left+right)*.5;
}
export function makeScene({width,height,pixels},depth){
  const hidden=hiddenLayer(width,height,pixels,depth);
  const focal=Math.max(width,height)*.85,records=new Float32Array((depth.length+hidden.count)*STRIDE);
  let k=0;
  for(const [layer,z] of [depth,hidden.z].entries()){
    function emit(x,y,span,d,sx,sy,edge){
      records[k++]=(x+span*.5-width/2)*d/focal;
      records[k++]=(height/2-y-span*.5)*d/focal;records[k++]=-d;
      records[k++]=sx;records[k++]=sy;records[k++]=.83*span;
      records[k++]=layer;records[k++]=edge;
    }
    function patch(x,y,span){
      if(x>=width||y>=height)return;
      const i=y*width+x;
      if(span===1){
        const d=z[i];if(!d||pixels[i*4+3]<128)return;
        const l=z[x?i-1:i]||d,r=z[x+1<width?i+1:i]||d;
        const t=z[y?i-width:i]||d,b=z[y+1<height?i+width:i]||d;
        emit(x,y,1,d,clamp(derivative(l,d,r),-d*.045,d*.045),
          clamp(derivative(t,d,b),-d*.045,d*.045),Math.max(Math.abs(r-l),Math.abs(t-b))>.06*d?1:0);
        return;
      }
      if(x+span<=width&&y+span<=height){
        const end=span-1,tl=z[i],tr=z[i+end],bl=z[i+end*width],br=z[i+end*(width+1)];
        if(tl&&tr&&bl&&br){
          // Inverse depth is affine across a planar surface in a pinhole camera.
          const center=(1/tl+1/tr+1/bl+1/br)*.25;
          const gx=(1/tr+1/br-1/tl-1/bl)/ (2*end),gy=(1/bl+1/br-1/tl-1/tr)/(2*end);
          let ok=(Math.abs(gx)+Math.abs(gy))*span<center*.12;
          // Check a margin because a Gaussian extends beyond its tile.
          const margin=Math.ceil(span*.7);
          for(let yy=Math.max(0,y-margin);ok&&yy<Math.min(height,y+span+margin);yy++){
            for(let xx=Math.max(0,x-margin);xx<Math.min(width,x+span+margin);xx++){
              const n=yy*width+xx,pred=center+gx*(xx-x-end*.5)+gy*(yy-y-end*.5);
              if(!z[n]||pixels[4*n+3]<128||Math.abs(1/z[n]-pred)>.009){
                ok=false;break;
              }
            }
          }
          if(ok){const d=1/center;emit(x,y,span,d,-gx*d*d,-gy*d*d,0);return}
        }
      }
      const half=span/2;
      patch(x,y,half);patch(x+half,y,half);patch(x,y+half,half);patch(x+half,y+half,half);
    }
    for(let y=0;y<height;y+=8)for(let x=0;x<width;x+=8)patch(x,y,8);
  }
  return {data:records.slice(0,k),hidden:hidden.color,depth,width,height,focal};
}

// Joint bilateral resampling aligns depth to nearby colour boundaries.
export function alignDepth(source,map,width,height){
  const out=new Float32Array(source.width*source.height);
  for(let y=0;y<source.height;y++)for(let x=0;x<source.width;x++){
    const i=y*source.width+x,k=i*4;
    const px=(x+.5)*width/source.width-.5,py=(y+.5)*height/source.height-.5;
    let sum=0,weights=0;
    for(let oy=-2;oy<=2;oy++)for(let ox=-2;ox<=2;ox++){
      const xx=clamp(x+ox,0,source.width-1),yy=clamp(y+oy,0,source.height-1);
      const n=(xx+yy*source.width)*4;
      const r=source.pixels[k]-source.pixels[n],g=source.pixels[k+1]-source.pixels[n+1],b=source.pixels[k+2]-source.pixels[n+2];
      const spatial=(ox*ox+oy*oy)*.24;
      const w=1/(1+spatial*spatial+(r*r+g*g+b*b)/250);
      const sx=clamp(Math.round(px+ox*width/source.width),0,width-1);
      const sy=clamp(Math.round(py+oy*height/source.height),0,height-1);
      sum+=map[sy*width+sx]*w;weights+=w;
    }
    out[i]=sum/weights;
  }
  return metricDepth(out);
}
