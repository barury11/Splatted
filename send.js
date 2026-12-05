const $=id=>document.getElementById(id);
const token=new URLSearchParams(location.hash.slice(1)).get('send')||sessionStorage.getItem('splatted.sender');
if(token){sessionStorage.setItem('splatted.sender',token);history.replaceState(null,'',location.pathname)}
const headers={'X-Splatted-Key':'Bearer '+(token||'')};
let uploading=false,receiver='',uploadError='';
async function poll(){
  try{
    const response=await fetch('/api/room',{headers,cache:'no-store'});
    if(!response.ok)throw Error('Otwórz aktualny link nadawcy z terminala studia.');
    const state=await response.json();receiver=state.receiver;
    $('launch').disabled=!receiver;$('copy').disabled=!receiver;$('pick').disabled=uploading||!state.sharp||state.state==='processing';
    if(!uploading)$('message').textContent=uploadError||({idle:'Studio gotowe do przyjęcia zdjęcia.',processing:'SHARP tworzy scenę 3DGS. Możesz zamknąć tę kartę.',ready:'Scena jest gotowa do automatycznego odbioru w goglach.',error:state.error}[state.state]);
  }catch(e){$('pick').disabled=true;$('message').textContent=e.message}
}
$('launch').onclick=()=>{
  const launch=new URL('https://www.oculus.com/open_url/');
  launch.searchParams.set('url',receiver);
  window.open(launch,'_blank','noopener,noreferrer');
};
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(receiver);$('copy').textContent='Link skopiowany'}
  catch{$('link').hidden=false;$('link').value=receiver;$('link').select()}
};
$('pick').onclick=()=>$('photo').click();
$('photo').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  uploading=true;uploadError='';$('pick').disabled=true;$('message').textContent='Wysyłanie zdjęcia…';
  try{
    const response=await fetch('/api/room/photo',{method:'POST',headers,body:file});
    if(!response.ok)throw Error(await response.json());
  }catch(e){uploadError=String(e.message)}
  finally{uploading=false;await poll()}
};
async function monitor(){await poll();setTimeout(monitor,3000)}
if(token)monitor();else $('message').textContent='Otwórz link nadawcy wyświetlony przez studio.';
