import {STRIDE} from './scene.js';
const vertex=`#version 300 es
precision highp float;precision highp int;
layout(location=0) in vec2 corner;
layout(location=1) in uint id;
uniform highp sampler2D geometry;
uniform mat4 view,projection;
uniform vec2 grid;
uniform float focal;uniform bool volume;uniform vec2 viewport;
out vec2 uv,photoUV;flat out float layer;flat out vec4 tint;
void main(){
 int perRow=volume?256:512,record=volume?4:2;
 ivec2 address=ivec2((int(id)%perRow)*record,int(id)/perRow);
 vec4 a=texelFetch(geometry,address,0),b=texelFetch(geometry,address+ivec2(1,0),0);
 tint=vec4(0);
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
   gl_Position=clip;gl_Position.xy+=clip.w*offset;return;
 }
 vec3 c=a.xyz;
 float d=-c.z;
 vec2 gridOffset=corner*b.y;
 float alongSlope=dot(gridOffset,vec2(a.w,b.x));
 vec3 ray=c/d;
 vec3 p=c+ray*alongSlope+vec3(gridOffset.x,-gridOffset.y,0.)*(d+alongSlope)/focal;
 gl_Position=projection*view*vec4(p,1.);
 uv=corner;layer=b.z;
 vec2 texOffset=mix(gridOffset,clamp(gridOffset,vec2(-.5),vec2(.5)),b.w);
 photoUV=.5+(vec2(ray.x,-ray.y)*focal+texOffset)/grid;
}`;
const fragment=`#version 300 es
precision highp float;
uniform sampler2D original,inpaint;
in vec2 uv,photoUV;flat in float layer;flat in vec4 tint;out vec4 outColor;
void main(){
 float r=dot(uv,uv);if(r>6.25)discard;
 vec4 color=tint;
 if(layer<1.5)color=layer<.5?texture(original,photoUV):texture(inpaint,photoUV);
 float alpha=color.a*.995*exp(-.5*r);outColor=vec4(color.rgb*alpha,alpha);
}`;

export class Renderer{
 constructor(gl){
  this.gl=gl;
  const program=gl.createProgram();
  for(const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type);gl.shaderSource(shader,src);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program,shader);
  }
  gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  this.uniform=Object.fromEntries(['view','projection','grid','focal','volume','viewport'].map(k=>[k,gl.getUniformLocation(program,k)]));
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-2.5,-2.5,2.5,-2.5,-2.5,2.5,2.5,2.5]),gl.STATIC_DRAW);
  gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);gl.enableVertexAttribArray(0);
  this.orderBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.orderBuffer);
  gl.vertexAttribIPointer(1,1,gl.UNSIGNED_INT,4,0);gl.enableVertexAttribArray(1);gl.vertexAttribDivisor(1,1);
  this.textures=['original','inpaint','geometry'].map((name,i)=>{
    gl.uniform1i(gl.getUniformLocation(program,name),i);return gl.createTexture();
  });
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.clearColor(.054,.072,.066,1);
 }
 setScene(scene,photo){
  const {data,hidden,width,height,focal}=scene;
  this.stride=photo?STRIDE:16;
  this.data=data;this.count=data.length/this.stride;this.last=null;
  this.sorted=new Uint32Array(this.count);this.bins=new Uint16Array(this.count);this.hist=new Uint32Array(4096);
  const gl=this.gl;
  for(let i=0;i<3;i++){
    gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,this.textures[i]);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,i===2?gl.NEAREST:gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,i===2?gl.NEAREST:gl.LINEAR);
    if(i===0&&photo)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,photo);
    if(i===1&&photo)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,hidden);
    if(i===2){
      const rows=Math.max(1,Math.ceil(data.length/4096)),packed=new Float32Array(rows*1024*4);
      packed.set(data);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1024,rows,0,gl.RGBA,gl.FLOAT,packed);
    }else{
      if(!photo)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }
  gl.uniform1i(this.uniform.volume,photo?0:1);gl.uniform2f(this.uniform.grid,width,height);gl.uniform1f(this.uniform.focal,focal);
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
  gl.uniformMatrix4fv(this.uniform.view,false,view);gl.uniformMatrix4fv(this.uniform.projection,false,proj);
  gl.uniform2f(this.uniform.viewport,w,h);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.count);
 }
}
