self.onmessage=async({data:{width,height,pixels}})=>{
  try{
    const {pipeline,RawImage,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js');
    env.allowLocalModels=false;
    env.backends.onnx.wasm.numThreads=1;
    const estimate=await pipeline('depth-estimation','onnx-community/depth-anything-v2-small',{
      device:'wasm',dtype:'q8',progress_callback:e=>{
        if(e.status==='progress'&&e.file?.endsWith('.onnx')&&Number.isFinite(e.progress))self.postMessage({status:'Pobieranie modelu głębi: '+Math.round(e.progress)+'%'});
      }
    });
    self.postMessage({status:'Model analizuje głębię zdjęcia…'});
    const {predicted_depth}=await estimate(new RawImage(pixels,width,height,4));
    const map=Float32Array.from(predicted_depth.data);
    self.postMessage({map,width,height},[map.buffer]);
  }catch(e){self.postMessage({error:e.message||String(e)})}
};
