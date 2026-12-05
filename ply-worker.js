// Import the binary little-endian 3DGS PLY exported by SHARP (OpenCV camera).
// Pool close splats in the source camera, preserving their mixture moments.
const sizes={float:4,float32:4,uint:4,uint32:4,int:4,int32:4,uchar:1,uint8:1};
const fields=['x','y','z','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
function layout(buffer){
  const prefix=new Uint8Array(buffer,0,Math.min(buffer.byteLength,32768));
  const header=new TextDecoder('ascii').decode(prefix).match(/^ply\r?\n[\s\S]*?end_header\r?\n/);
  if(!header||!header[0].includes('format binary_little_endian 1.0'))throw Error('Wybierz binarny plik PLY wyeksportowany przez SHARP.');
  const elements={},view=new DataView(buffer);
  let current,offset=header[0].length;
  for(const line of header[0].split(/\r?\n/)){
    const [tag,a,b]=line.trim().split(/\s+/);
    if(tag==='element'){
      const count=Number(b);if(!Number.isSafeInteger(count)||count<0)throw Error('Niepoprawny nagłówek PLY.');
      current={count,stride:0,props:{}};elements[a]=current;
    }else if(tag==='property'){
      if(!current||!Object.hasOwn(sizes,a))throw Error('Nieobsługiwany typ danych PLY.');
      current.props[b]={type:a,offset:current.stride};current.stride+=sizes[a];
    }
  }
  for(const e of Object.values(elements)){e.offset=offset;offset+=e.count*e.stride}
  if(offset>buffer.byteLength)throw Error('Niepełny plik PLY.');
  const v=elements.vertex;
  if(!v||v.count>3000000||fields.some(k=>!['float','float32'].includes(v.props[k]?.type)))throw Error('Brak wymaganych parametrów splatów 3DGS.');
  const intrinsic=elements.intrinsic,size=elements.image_size;
  if(intrinsic?.count!==9||size?.count!==2||intrinsic.stride!==4||size.stride!==4)throw Error('Brak kalibracji kamery SHARP.');
  const width=view.getUint32(size.offset,true),height=view.getUint32(size.offset+4,true),focal=view.getFloat32(intrinsic.offset,true);
  if(!width||!height||!(focal>0&&Number.isFinite(focal)))throw Error('Niepoprawna kalibracja kamery.');
  return {v,view,width,height,focal,at:fields.map(k=>v.props[k].offset)};
}
function convert(buffer){
  const {v,view,width,height,focal,at}=layout(buffer);
  const codes=new Int32Array(v.count);
  let groups,side=500;
  do{
    groups=new Map();codes.fill(-1);
    const pool=v.count>210000;
    for(let i=0,base=v.offset;i<v.count;i++,base+=v.stride){
      const x=view.getFloat32(base+at[0],true),y=view.getFloat32(base+at[1],true),z=view.getFloat32(base+at[2],true);
      if(!(z>.015&&z<4000)||!Number.isFinite(x+y)||view.getFloat32(base+at[6],true)<-5)continue;
      const u=Math.floor((x/z*focal/Math.max(width,height)+.75)*side);
      const w=Math.floor((y/z*focal/Math.max(width,height)+.75)*side);
      if(u<0||w<0||u>=1024||w>=1024)continue;
      const key=pool?(Math.floor(Math.log(z)*19)+100)*1048576+w*1024+u:i;
      if(!groups.has(key))groups.set(key,groups.size);
      codes[i]=groups.get(key);
    }
    side=Math.floor(side*.76);
  }while(groups.size>220000);
  const n=groups.size;if(!n)throw Error('Plik nie zawiera widocznych splatów.');
  const sums=new Float64Array(n*16),anchor=new Float32Array(n*3);
  const sample=new Float64Array(14);
  for(let i=0,base=v.offset;i<v.count;i++,base+=v.stride){
    const group=codes[i];if(group<0)continue;
    for(let j=0;j<14;j++)sample[j]=view.getFloat32(base+at[j],true);
    if(!sample.every(Number.isFinite))continue;
    const [x,cy,cz,red,green,blue,logit,s0,s1,s2,qw,qx,qy,qz]=sample;
    const y=-cy,z=-cz,ln=Math.hypot(qw,qx,qy,qz);if(ln<1e-8)continue;
    const a=qw/ln,b=qx/ln,c=qy/ln,d=qz/ln;
    const r0=1-2*(c*c+d*d),r1=2*(b*c-a*d),r2=2*(b*d+a*c);
    const r3=-2*(b*c+a*d),r4=2*(b*b+d*d)-1,r5=-2*(c*d-a*b);
    const r6=-2*(b*d-a*c),r7=-2*(c*d+a*b),r8=2*(b*b+c*c)-1;
    const sx=Math.exp(2*Math.min(6,s0)),sy=Math.exp(2*Math.min(6,s1)),sz=Math.exp(2*Math.min(6,s2));
    const xx=r0*r0*sx+r1*r1*sy+r2*r2*sz,xy=r0*r3*sx+r1*r4*sy+r2*r5*sz;
    const xz=r0*r6*sx+r1*r7*sy+r2*r8*sz,yy=r3*r3*sx+r4*r4*sy+r5*r5*sz;
    const yz=r3*r6*sx+r4*r7*sy+r5*r8*sz,zz=r6*r6*sx+r7*r7*sy+r8*r8*sz;
    const alpha=1/(1+Math.exp(-logit)),u=x/z,h=y/z;
    const area=Math.sqrt(Math.max(1e-24,(xx-2*u*xz+u*u*zz)*(yy-2*h*yz+h*h*zz)-(xy-h*xz-u*yz+u*h*zz)**2));
    const weight=Math.max(1e-18,area*alpha),k=group*16,j=group*3;
    if(!sums[k]){anchor[j]=x;anchor[j+1]=y;anchor[j+2]=z}
    const dx=x-anchor[j],dy=y-anchor[j+1],dz=z-anchor[j+2];
    sums[k]+=weight;sums[k+1]+=weight*dx;sums[k+2]+=weight*dy;sums[k+3]+=weight*dz;
    sums[k+4]+=weight*(xx+dx*dx);sums[k+5]+=weight*(xy+dx*dy);sums[k+6]+=weight*(xz+dx*dz);
    sums[k+7]+=weight*(yy+dy*dy);sums[k+8]+=weight*(yz+dy*dz);sums[k+9]+=weight*(zz+dz*dz);
    sums[k+10]+=weight*red;sums[k+11]+=weight*green;sums[k+12]+=weight*blue;
  }
  const output=new Float32Array(n*16);
  let count=0;
  for(let i=0;i<n;i++){
    const k=16*i,j=3*i,w=sums[k];if(!w)continue;
    const dx=sums[k+1]/w,dy=sums[k+2]/w,dz=sums[k+3]/w;
    const x=anchor[j]+dx,y=anchor[j+1]+dy,z=anchor[j+2]+dz;
    const xx=sums[k+4]/w-dx*dx,xy=sums[k+5]/w-dx*dy,xz=sums[k+6]/w-dx*dz;
    const yy=sums[k+7]/w-dy*dy,yz=sums[k+8]/w-dy*dz,zz=sums[k+9]/w-dz*dz;
    const u=x/z,h=y/z;
    const area=Math.sqrt(Math.max(1e-24,(xx-2*u*xz+u*u*zz)*(yy-2*h*yz+h*h*zz)-(xy-h*xz-u*yz+u*h*zz)**2));
    output.set([x,y,z,Math.min(.995,w/area),xx,xy,xz,yy,yz,zz,0,0,
      .5+.28209479*sums[k+10]/w,.5+.28209479*sums[k+11]/w,.5+.28209479*sums[k+12]/w,1],16*count++);
  }
  if(!count)throw Error('Niepoprawne parametry splatów.');
  const data=output.subarray(0,count*16),depths=new Float32Array(count);
  for(let i=0;i<count;i++)depths[i]=-data[16*i+2];
  return {data,width,height,focal,focus:depths.sort()[Math.floor(count/2)]};
}
self.onmessage=async({data:file})=>{
  try{
    if(file.size>180*1024*1024)throw Error('Plik przekracza 180 MB.');
    const scene=convert(await file.arrayBuffer());self.postMessage(scene,[scene.data.buffer]);
  }catch(e){self.postMessage({error:e.message})}
};
