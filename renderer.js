import {STRIDE} from './scene.js';
const vertex=`#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec3 centre;
layout(location=2) in vec3 radii;
layout(location=3) in vec3 rgb;
uniform mat4 view,projection;
uniform vec2 viewport;
out vec2 uv;out vec3 color;
void main(){
 vec4 eye=view*vec4(centre,1), clip=projection*eye;
 if(clip.w<0.08){gl_Position=vec4(2.,2.,2.,1.);uv=vec2(4);color=rgb;return;}
 float z=-eye.z;
 vec3 jx=vec3(1.,0.,eye.x/z)*projection[0][0]/z;
 vec3 jy=vec3(0.,1.,eye.y/z)*projection[1][1]/z;
 mat3 axes=mat3(view)*mat3(radii.x,0.,0.,0.,radii.y,0.,0.,0.,radii.z);
 vec3 ax=jx*axes, ay=jy*axes;
 float xx=dot(ax,ax)+0.4/(viewport.x*viewport.x);
 float xy=dot(ax,ay), yy=dot(ay,ay)+0.4/(viewport.y*viewport.y);
 float l=sqrt(xx), b=xy/l;
 vec2 offset=vec2(l*corner.x,b*corner.x+sqrt(max(1e-12,yy-b*b))*corner.y);
 gl_Position=clip;gl_Position.xy+=offset*clip.w;uv=corner;color=rgb;
}`;
const fragment=`#version 300 es
precision mediump float;
in vec2 uv;in vec3 color;out vec4 outColor;
void main(){float r=dot(uv,uv);if(r>6.25)discard;float a=.98*exp(-.5*r);outColor=vec4(color*a,a);}`;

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
  this.uniform=Object.fromEntries(['view','projection','viewport'].map(k=>[k,gl.getUniformLocation(program,k)]));
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-2.5,-2.5,2.5,-2.5,-2.5,2.5,2.5,2.5]),gl.STATIC_DRAW);
  gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);gl.enableVertexAttribArray(0);
  this.instances=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.instances);
  for(let i=1;i<=3;i++){
    gl.vertexAttribPointer(i,3,gl.FLOAT,false,STRIDE*4,(i-1)*12);gl.enableVertexAttribArray(i);gl.vertexAttribDivisor(i,1);
  }
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.clearColor(.054,.072,.066,1);
 }
 setScene(data){
  this.data=data;this.count=data.length/STRIDE;this.last=null;
  this.sorted=new Float32Array(data.length);this.bins=new Uint16Array(this.count);
  this.hist=new Uint32Array(4096);
 }
 sort(v){
  const axis=[v[2],v[6],v[10]];
  if(this.last&&axis.reduce((sum,n,i)=>sum+n*this.last[i],0)>.9997)return;
  this.last=axis;const {data,bins,hist,sorted}=this;hist.fill(0);
  // Scenes have depth < 12 metres and fixed camera intrinsics.
  for(let i=0,k=0;i<bins.length;i++,k+=STRIDE){
    const d=data[k]*axis[0]+data[k+1]*axis[1]+data[k+2]*axis[2];
    bins[i]=Math.min(4095,Math.max(0,Math.floor((d+16)*128)));hist[bins[i]]++;
  }
  let total=0;for(let i=0;i<hist.length;i++){const n=hist[i];hist[i]=total;total+=n}
  for(let i=0,k=0;i<bins.length;i++,k+=STRIDE){
    const target=hist[bins[i]]++*STRIDE;
    for(let j=0;j<STRIDE;j++)sorted[target+j]=data[k+j];
  }
  const gl=this.gl;gl.bindBuffer(gl.ARRAY_BUFFER,this.instances);gl.bufferData(gl.ARRAY_BUFFER,sorted,gl.DYNAMIC_DRAW);
 }
 draw(view,proj,x,y,w,h){
  const gl=this.gl;gl.viewport(x,y,w,h);
  gl.uniformMatrix4fv(this.uniform.view,false,view);gl.uniformMatrix4fv(this.uniform.projection,false,proj);
  gl.uniform2f(this.uniform.viewport,w,h);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.count);
 }
}
