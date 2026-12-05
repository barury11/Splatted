import {STRIDE} from './scene.js';
const vertex=`#version 300 es
precision highp float;precision highp int;
layout(location=0) in vec2 corner;
layout(location=1) in uint id;
uniform highp sampler2D geometry,sourceDepth;
uniform bool hasReference;
uniform mat4 view,projection;
uniform vec2 grid;
uniform float focal;uniform bool volume;uniform vec2 viewport;
out vec2 uv,photoUV;out float edgeDepth;flat out float layer;flat out vec4 tint;flat out float detailWeight;
void main(){
 int perRow=volume?256:512,record=volume?4:2;
 ivec2 address=ivec2((int(id)%perRow)*record,int(id)/perRow);
 vec4 a=texelFetch(geometry,address,0),b=texelFetch(geometry,address+ivec2(1,0),0);
 tint=vec4(0);detailWeight=0.;edgeDepth=0.;
 if(volume){
   vec4 c=texelFetch(geometry,address+ivec2(2,0),0);
   vec3 rgb=texelFetch(geometry,address+ivec2(3,0),0).rgb;
   vec4 eye=view*vec4(a.xyz,1.),clip=projection*eye;
   layer=2.;uv=corner;photoUV=vec2(0);tint=vec4(clamp(rgb,0.,1.),a.w);
   if(clip.w<.065){gl_Position=vec4(2.,2.,2.,1.);return;}
   mat3 covariance=mat3(b.x,b.y,b.z,b.y,b.w,c.x,b.z,c.x,c.y);
   vec3 jx=vec3(1.,0.,eye.x/clip.w)*mat3(view)*projection[0][0]/clip.w;
   vec3 jy=vec3(0.,1.,eye.y/clip.w)*mat3(view)*projection[1][1]/clip.w;
   float xx=max(1e-12,dot(jx,covariance*jx))+.4/(viewport.x*viewport.x);
   float xy=dot(jx,covariance*jy), yy=dot(jy,covariance*jy)+.4/(viewport.y*viewport.y);
   float l=sqrt(xx),m=xy/l;
   vec2 offset=vec2(l*corner.x,m*corner.x+sqrt(max(1e-12,yy-m*m))*corner.y);
   if(hasReference){
     // Conditional mean of the 3D Gaussian under this eye's projection.
     float sy=corner.y/sqrt(max(1e-12,yy-m*m)),sx=(corner.x-m*sy)/l;
     vec3 surface=a.xyz+covariance*(jx*sx+jy*sy);
     photoUV=.5+vec2(surface.x,-surface.y)*focal/(grid*max(.02,-surface.z));
     vec2 centerUV=.5+vec2(a.x,-a.y)*focal/(grid*(-a.z));
     float front=textureLod(sourceDepth,centerUV,0.).r;
     vec3 observer=-transpose(mat3(view))*view[3].xyz;
     float angle=length(normalize(a.xyz-observer)-normalize(a.xyz));
     if(front>0.)detailWeight=(1.-smoothstep(.035,.13,abs(log(-a.z/front))))
                          *(1.-smoothstep(.08,.38,angle));
   }
   gl_Position=clip;gl_Position.xy+=clip.w*offset;return;
 }
 vec3 c=a.xyz;
 float d=-c.z;
 vec2 gridOffset=corner*b.y;
 float alongSlope=dot(gridOffset,vec2(a.w,b.x));
 vec3 ray=c/d;
 float planeDepth=d/clamp(1.-alongSlope/d,.55,1.8);
 vec3 p=(ray+vec3(gridOffset.x,-gridOffset.y,0.)/focal)*planeDepth;
 gl_Position=projection*view*vec4(p,1.);
 uv=corner;layer=b.z;
 if(layer<.5&&b.w>.5)edgeDepth=planeDepth;
 photoUV=.5+(vec2(ray.x,-ray.y)*focal+gridOffset)/grid;
}`;
const fragment=`#version 300 es
precision highp float;
uniform sampler2D original,inpaint;uniform highp sampler2D sourceDepth;
in vec2 uv,photoUV;in float edgeDepth;flat in float layer;flat in vec4 tint;flat in float detailWeight;out vec4 outColor;
void main(){
 float r=dot(uv,uv);if(r>6.25)discard;
 vec4 color=tint;
 if(layer<1.5)color=layer<.5?texture(original,photoUV):texture(inpaint,photoUV);
 if(detailWeight>0.){
   vec2 margin=min(photoUV,1.-photoUV);
   float weight=detailWeight*smoothstep(0.,.008,min(margin.x,margin.y));
   color.rgb=mix(color.rgb,texture(original,photoUV).rgb,.90*weight);
 }
 float kernel=exp(-.5*r);
 float coverage=1.;
 if(edgeDepth>0.){
   float observed=texture(sourceDepth,photoUV).r;
   coverage=1.-smoothstep(.035,.12,abs(observed-edgeDepth)/edgeDepth);
 }
 float alpha=coverage*color.a*(layer<1.5?1.-exp(-3.2*kernel):.995*kernel);outColor=vec4(color.rgb*alpha,alpha);
}`;

// A source-camera depth buffer guards against projecting foreground details onto
// Gaussians that only become visible when the viewer steps sideways.
function visibility(scene){
 const scale=256/Math.max(scene.width,scene.height);
 const w=Math.max(1,Math.round(scene.width*scale)),h=Math.max(1,Math.round(scene.height*scale));
 const z=new Float32Array(w*h),data=scene.data;
 for(let k=0;k<data.length;k+=16){
   const depth=-data[k+2];if(depth<=0||data[k+3]<.12)continue;
   const x=Math.floor(w*(.5+data[k]*scene.focal/(depth*scene.width)));
   const y=Math.floor(h*(.5-data[k+1]*scene.focal/(depth*scene.height)));
   if(x<0||x>=w||y<0||y>=h)continue;
   const i=y*w+x;if(!z[i]||depth<z[i])z[i]=depth;
 }
 return {w,h,z};
}

export class Renderer{
 constructor(gl){
  this.gl=gl;this.parallax=1;this.adjustedView=new Float32Array(16);
  const program=gl.createProgram();
  for(const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type);gl.shaderSource(shader,src);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program,shader);
  }
  gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  this.uniform=Object.fromEntries(['view','projection','grid','focal','volume','viewport','hasReference'].map(k=>[k,gl.getUniformLocation(program,k)]));
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-2.5,-2.5,2.5,-2.5,-2.5,2.5,2.5,2.5]),gl.STATIC_DRAW);
  gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);gl.enableVertexAttribArray(0);
  this.orderBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.orderBuffer);
  gl.vertexAttribIPointer(1,1,gl.UNSIGNED_INT,4,0);gl.enableVertexAttribArray(1);gl.vertexAttribDivisor(1,1);
  this.textures=['original','inpaint','geometry','sourceDepth'].map((name,i)=>{
    gl.uniform1i(gl.getUniformLocation(program,name),i);return gl.createTexture();
  });
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.clearColor(.054,.072,.066,1);
 }
 setScene(scene,photo,reference=null){
  const {data,hidden,width,height,focal}=scene;
  this.stride=photo?STRIDE:16;
  this.data=data;this.count=data.length/this.stride;this.last=null;
  this.sorted=new Uint32Array(this.count);this.bins=new Uint16Array(this.count);this.hist=new Uint32Array(4096);
  const gl=this.gl;
  for(let i=0;i<4;i++){
    gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,this.textures[i]);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,i>=2?gl.NEAREST:gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,i>=2?gl.NEAREST:gl.LINEAR);
    if(i===0&&(photo||reference))gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,photo||reference);
    if(i===1&&photo)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,hidden);
    if(i===2){
      const rows=Math.max(1,Math.ceil(data.length/4096)),packed=new Float32Array(rows*1024*4);
      packed.set(data);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1024,rows,0,gl.RGBA,gl.FLOAT,packed);
    }else if(i===3){
      const mask=photo?{w:width,h:height,z:scene.depth}:
                 reference?visibility(scene):{w:1,h:1,z:new Float32Array(1)};
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,mask.w,mask.h,0,gl.RED,gl.FLOAT,mask.z);
    }else{
      if(!photo&&!(i===0&&reference))gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }
  gl.uniform1i(this.uniform.hasReference,reference?1:0);gl.uniform1i(this.uniform.volume,photo?0:1);gl.uniform2f(this.uniform.grid,width,height);gl.uniform1f(this.uniform.focal,focal);
 }
 sort(v){
  const axis=[v[2],v[6],v[10]];
  if(this.last&&axis.reduce((sum,n,i)=>sum+n*this.last[i],0)>.9997)return;
  this.last=axis;const {data,bins,hist,sorted}=this;hist.fill(0);
  // Compress distant depth bins while retaining precision around the viewer.
  for(let i=0,k=0;i<bins.length;i++,k+=this.stride){
    const d=data[k]*axis[0]+data[k+1]*axis[1]+data[k+2]*axis[2];
    bins[i]=Math.min(4095,Math.max(0,Math.floor(2048+2047*d/(3+Math.abs(d)))));hist[bins[i]]++;
  }
  let total=0;for(let i=0;i<hist.length;i++){const n=hist[i];hist[i]=total;total+=n}
  for(let i=0;i<bins.length;i++)sorted[hist[bins[i]]++]=i;
  const gl=this.gl;gl.bindBuffer(gl.ARRAY_BUFFER,this.orderBuffer);gl.bufferData(gl.ARRAY_BUFFER,sorted,gl.DYNAMIC_DRAW);
 }
 draw(view,proj,x,y,w,h){
  const gl=this.gl;gl.viewport(x,y,w,h);
  if(this.parallax!==1){
    this.adjustedView.set(view);
    for(let i=12;i<=14;i++)this.adjustedView[i]*=this.parallax;
    view=this.adjustedView;
  }
  gl.uniformMatrix4fv(this.uniform.view,false,view);gl.uniformMatrix4fv(this.uniform.projection,false,proj);
  gl.uniform2f(this.uniform.viewport,w,h);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.count);
 }
}
