function fitTile(tile,base,x0,y0,width,height,stride){
  // Monocular inverse depth has independent scale and offset in each crop.
  // Align on the interior, downweighting large residuals on the second fit.
  let scale=1,offset=0,rms=Infinity,correlation=0;
  const border=Math.floor(Math.min(width,height)*.04);
  for(let pass=0;pass<2;pass++){
    let weight=0,sx=0,sy=0,sxx=0,syy=0,sxy=0;
    for(let y=border;y<height-border;y+=4)for(let x=border;x<width-border;x+=4){
      const a=tile[y*width+x],b=base[(y+y0)*stride+x+x0];
      const w=Math.min(1,Math.max(1e-5,rms*2)/Math.max(1e-8,Math.abs(a*scale+offset-b)));
      weight+=w;sx+=w*a;sy+=w*b;sxx+=w*a*a;syy+=w*b*b;sxy+=w*a*b;
    }
    if(!weight)return null;
    const vx=sxx-sx*sx/weight,vy=syy-sy*sy/weight,cov=sxy-sx*sy/weight;
    if(vx<1e-8||vy<1e-8||cov<=0)return null;
    scale=cov/vx;offset=(sy-scale*sx)/weight;
    rms=Math.sqrt(Math.max(0,(vy-scale*cov)/weight));correlation=cov/Math.sqrt(vx*vy);
  }
  return {scale,offset,confidence:Math.min(.9,Math.max(0,(correlation-.55)*2.5))};
}

self.onmessage=async({data:{width,height,pixels}})=>{
  try{
    const {pipeline,RawImage,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js');
    env.allowLocalModels=false;env.backends.onnx.wasm.numThreads=1;
    const estimate=await pipeline('depth-estimation','onnx-community/depth-anything-v2-small',{
      device:'wasm',dtype:'q8',progress_callback:e=>{
        if(e.status==='progress'&&e.file?.endsWith('.onnx')&&Number.isFinite(e.progress))self.postMessage({status:'Pobieranie modelu głębi: '+Math.round(e.progress)+'%'});
      }
    });
    self.postMessage({status:'Model analizuje głębię zdjęcia…'});
    const raw=new RawImage(pixels,width,height,4);
    const scale=Math.min(1,640/Math.max(width,height));
    const coarse=await raw.resize(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
    const prediction=await estimate(coarse);
    const map=Float32Array.from(prediction.predicted_depth.data);
    const refine=Math.max(width,height)>=512&&Math.min(width,height)>=180;
    self.postMessage({map,width:coarse.width,height:coarse.height,final:!refine});
    if(!refine)return;

    const base=new Float32Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const px=Math.max(0,Math.min(coarse.width-1,(x+.5)*coarse.width/width-.5));
      const py=Math.max(0,Math.min(coarse.height-1,(y+.5)*coarse.height/height-.5));
      const ix=Math.floor(px),iy=Math.floor(py),j=iy*coarse.width+ix;
      const right=Math.min(ix+1,coarse.width-1)-ix,down=(Math.min(iy+1,coarse.height-1)-iy)*coarse.width;
      const tx=px-ix,ty=py-iy;
      base[y*width+x]=(1-ty)*((1-tx)*map[j]+tx*map[j+right])+ty*((1-tx)*map[j+down]+tx*map[j+down+right]);
    }
    const residual=new Float32Array(base.length),weights=new Float32Array(base.length);
    const w=Math.round(width*.65),h=Math.round(height*.65);
    let pass=0;
    for(const y0 of [0,height-h])for(const x0 of [0,width-w]){
      self.postMessage({status:'Możesz już wejść do VR. Dopracowywanie detali '+(++pass)+' z 4…'});
      const crop=await raw.crop([x0,y0,x0+w-1,y0+h-1]);
      const {predicted_depth}=await estimate(crop),tile=predicted_depth.data;
      const fit=fitTile(tile,base,x0,y0,w,h,width);
      if(!fit)continue;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const wx=Math.min(1,x0?(x+.5)/(.15*w):1,x0+w<width?(w-x-.5)/(.15*w):1);
        const wy=Math.min(1,y0?(y+.5)/(.15*h):1,y0+h<height?(h-y-.5)/(.15*h):1);
        const i=(y0+y)*width+x0+x,weight=wx*wy;
        residual[i]+=weight*fit.confidence*(tile[y*w+x]*fit.scale+fit.offset-base[i]);weights[i]+=weight;
      }
    }
    for(let i=0;i<base.length;i++)if(weights[i])base[i]+=residual[i]/weights[i];
    self.postMessage({map:base,width,height,final:true},[base.buffer]);
  }catch(e){self.postMessage({error:e.message||String(e)})}
};
