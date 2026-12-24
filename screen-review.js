import {assertFrameProvenance,digestFrame,savedFrameTime} from './review-provenance.js';
import {attachPractice} from './live-practice-view.js';
import {reviewEquityInput} from './review-equity.js';
import {previewDimensions,captureOptions,captureHealth,orientationDegrees,orientedDimensions,shareOptions,shareError,shareTrackState} from './capture-view.js';
import {validateReview,reviewSlotDefaults,selectReviewComponent} from './review-validation.js';
const $=id=>document.getElementById(id),video=$('video'),frame=$('frame'),ink=$('ink'),ctx=ink.getContext('2d');
let stream=null,url=null,source='none',frozen=false,drawing=false,point=null,revision=0,reviewPending=false,frameVersion=0,lastReview=null;
let reviewWorker=null,frozenTime=null;
let verifiedReview=null,sourceWidth=0,sourceHeight=0,qualityTimer=null,lastSample=null,frames=0,frameCallback=null;
const screen=$('screen');
let practice=null,selecting=false,shareAttempt=0,shareSurface='',lastVideoFrame=null,shareState='ended',startedAt=0;
let rotation=0;
try{const pref=JSON.parse(localStorage.getItem('poker-screen-preferences')||'{}');if(['480','720','960','native'].includes(pref.size))$('preview-size').value=pref.size;if(['detail','smooth'].includes(pref.profile))$('capture-profile').value=pref.profile;if(['auto','left','right','flip'].includes(pref.orientation))$('orientation').value=pref.orientation;rotation=orientationDegrees($('orientation').value);}catch{}
function preferences(){try{localStorage.setItem('poker-screen-preferences',JSON.stringify({size:$('preview-size').value,profile:$('capture-profile').value,orientation:$('orientation').value}));}catch{}}
function fitPreview(){const {width:w,height:h}=orientedDimensions(sourceWidth||1536,sourceHeight||709,rotation);const val=$('preview-size').value,full=document.fullscreenElement===screen,available=Math.max(1,screen.parentElement.clientWidth-12),height=Math.max(100,window.innerHeight*(full?1:.55));const fit=previewDimensions(w,h,full?window.innerWidth:val==='native'?w:Number(val),full?window.innerWidth:available,height,val==='native'&&!full);if(fit){screen.style.width=fit.width+'px';screen.style.height=fit.height+'px';screen.style.aspectRatio=w+'/'+h;const actual=screen.getBoundingClientRect();const v=orientedDimensions(actual.width,actual.height,rotation);video.style.width=v.width+'px';video.style.height=v.height+'px';video.style.transform='translate(-50%,-50%) rotate('+rotation+'deg)';}}
function stopStats(){lastVideoFrame=null;if(qualityTimer!==null)clearInterval(qualityTimer);qualityTimer=null;if(frameCallback!==null&&video.cancelVideoFrameCallback)video.cancelVideoFrameCallback(frameCallback);frameCallback=null;lastSample=null;frames=0;}
function measure(){if(source!=='share'||!stream)return;const track=stream.getVideoTracks()[0],settings=track?.getSettings?.()||{},q=video.getVideoPlaybackQuality?.(),now=performance.now(),count=q?.totalVideoFrames??frames;let fps=null;if(lastSample&&now>lastSample.time)fps=Math.max(0,(count-lastSample.count)*1000/(now-lastSample.time));if(lastSample&&count>lastSample.count)lastVideoFrame=now;lastSample={time:now,count};const next=shareTrackState(track,!!video.videoWidth&&video.readyState>=2,lastVideoFrame??startedAt,now);if(next!==shareState){shareState=next;if(next!=='ready')practice?.pause();if(!frozen){status(next==='ready'?'Screen preview connected.':next==='muted'?'Capture temporarily paused. Restore the UxPlay window.':next==='stalled'?'No new video frames. Restore the source window or switch source.':'Waiting for video frames…');}controls();}$('share-recovery').hidden=next==='ready'||(next==='waiting'&&now-startedAt<5000);const rect=screen.getBoundingClientRect();$('capture-health').textContent=captureHealth({width:video.videoWidth,height:video.videoHeight,sourceWidth:settings.width,sourceHeight:settings.height,renderWidth:orientedDimensions(rect.width,rect.height,rotation).width,renderHeight:orientedDimensions(rect.width,rect.height,rotation).height,fps,dropped:q?.droppedVideoFrames,total:q?.totalVideoFrames})||'Waiting for frames';$('quality-tip').textContent=video.videoWidth&&Math.max(video.videoWidth,video.videoHeight)<1000?'Low incoming resolution. Enlarge the UxPlay source window and reconnect; changing preview size cannot restore detail.':'Incoming resolution depends on UxPlay and the browser. Small preview does not reduce source resolution.';}
function startStats(){stopStats();if(video.requestVideoFrameCallback){const tick=()=>{if(source!=='share')return;frames++;lastVideoFrame=performance.now();frameCallback=video.requestVideoFrameCallback(tick);};frameCallback=video.requestVideoFrameCallback(tick);}measure();qualityTimer=setInterval(measure,1000);}
$('preview-size').onchange=()=>{preferences();fitPreview();};$('capture-profile').onchange=async()=>{preferences();if(source!=='share'||!stream)return;const track=stream.getVideoTracks()[0];try{track.contentHint=$('capture-profile').value==='detail'?'detail':'motion';await track.applyConstraints(captureOptions($('capture-profile').value).video);status('Capture preference updated.');}catch{status('Browser could not apply the preference; current capture preserved. Reconnect to retry.');}};
$('fullscreen').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await screen.requestFullscreen();}catch(e){status(e.message);}};
window.addEventListener('resize',fitPreview);document.addEventListener('fullscreenchange',fitPreview);
function cancelReviewEquity(){if(reviewWorker){reviewWorker.terminate();reviewWorker=null;}$('review-equity').hidden=true;$('review-equity-result').textContent='';$('calculate-review').disabled=true;}
function resetReview(){cancelReviewEquity();frameVersion++;lastReview=null;verifiedReview=null;$('verify-panel').hidden=true;$('export-verified').disabled=true;$('export-review').disabled=true;$('review-overlay').hidden=true;$('review-result').hidden=true;}
function status(msg){$('status').textContent=msg;}
function controls(){practice?.refresh();$('share').disabled=selecting;$('share-mode').disabled=selecting;$('recording-controls').hidden=source!=='recording';$('timeline').disabled=source!=='recording'||!Number.isFinite(video.duration);$('recognize').disabled=!frozen||!['image','recording'].includes(source)||reviewPending;$('stop').disabled=source==='none';$('freeze').disabled=frozen||source==='none'||!video.videoWidth;$('resume').disabled=!frozen||source==='image';$('clear').disabled=!frozen;video.hidden=source==='none'||frozen;frame.hidden=!frozen;ink.hidden=!frozen;$('empty').hidden=source!=='none';}
function stop(){practice?.stop();shareAttempt++;selecting=false;shareSurface='';shareState='ended';$('share-source').textContent='';$('share-recovery').hidden=true;revision++;stopStats();sourceWidth=sourceHeight=0;$('capture-health').textContent='No capture';resetReview();if(stream)stream.getTracks().forEach(t=>t.stop());stream=null;video.pause();video.srcObject=null;video.removeAttribute('src');video.load();if(url)URL.revokeObjectURL(url);url=null;source='none';frozen=false;frozenTime=null;drawing=false;point=null;controls();fitPreview();}
function size(w,h){if(w!==sourceWidth||h!==sourceHeight)practice?.reset();resetReview();sourceWidth=w;sourceHeight=h;const dims=orientedDimensions(w,h,rotation);frame.width=ink.width=dims.width;frame.height=ink.height=dims.height;fitPreview();}
function drawRotated(target,sourceImage,degrees,w,h){const c=target.getContext('2d');c.save();c.translate(target.width/2,target.height/2);c.rotate(degrees*Math.PI/180);c.drawImage(sourceImage,-w/2,-h/2,w,h);c.restore();}
$('orientation').onchange=()=>{const next=orientationDegrees($('orientation').value),delta=next-rotation;if(next===rotation)return;let old=null,oldInk=null;if(frozen){old=document.createElement('canvas');oldInk=document.createElement('canvas');old.width=oldInk.width=frame.width;old.height=oldInk.height=frame.height;old.getContext('2d').drawImage(frame,0,0);oldInk.getContext('2d').drawImage(ink,0,0);}practice?.reset();rotation=next;preferences();if(old){size(sourceWidth,sourceHeight);drawRotated(frame,old,delta,old.width,old.height);drawRotated(ink,oldInk,delta,oldInk.width,oldInk.height);}else fitPreview();controls();};

$('share').onclick=async()=>{
 if(selecting)return;selecting=true;const attempt=++shareAttempt;controls();let candidate=null;
 const mode=$('share-mode').value;
 try{
  if(!navigator.mediaDevices?.getDisplayMedia)throw Error('Screen capture is unavailable. Use Chrome or Edge on localhost.');
  candidate=await navigator.mediaDevices.getDisplayMedia(shareOptions($('capture-profile').value,mode));
  if(attempt!==shareAttempt){candidate.getTracks().forEach(t=>t.stop());return;}
  const track=candidate.getVideoTracks()[0];if(!track)throw Error('No video track returned.');
  const surface=track.getSettings?.().displaySurface||'unknown';
  // Validate playback on a temporary video before releasing the current capture.
  const probe=document.createElement('video');probe.muted=true;probe.playsInline=true;probe.srcObject=candidate;
  let timeout;
  try{await Promise.race([probe.play(),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('No video received. Restore the AirPlay window and try Compatibility mode.')),8000);})]);}
  finally{clearTimeout(timeout);probe.pause();probe.srcObject=null;}
  if(attempt!==shareAttempt){candidate.getTracks().forEach(t=>t.stop());return;}
  stop();const id=revision;stream=candidate;source='share';shareSurface=mode==='monitor'?'monitor':surface;shareState='waiting';startedAt=performance.now();video.srcObject=stream;
  $('share-source').textContent='Source: '+(track.label||'Selected display')+' · '+shareSurface;
  try{track.contentHint=$('capture-profile').value==='detail'?'detail':'motion';}catch{}
  track.addEventListener('ended',()=>{if(stream===candidate){stop();status('Screen sharing ended. Click Share / switch source to reconnect.');$('share-recovery').hidden=false;}});
  track.addEventListener('mute',()=>{if(stream===candidate)measure();});
  track.addEventListener('unmute',()=>{if(stream===candidate){lastVideoFrame=performance.now();measure();}});
  await video.play();if(id!==revision)return;startStats();controls();
  if(shareState==='ready')status('Screen preview connected.');
 }catch(e){if(candidate&&stream!==candidate)candidate.getTracks().forEach(t=>t.stop());if(attempt===shareAttempt){status(shareError(e));$('share-recovery').hidden=false;}else if(candidate&&stream===candidate){stop();status(shareError(e));$('share-recovery').hidden=false;}}
 finally{if(attempt===shareAttempt){selecting=false;controls();}}
};
$('stop').onclick=()=>{stop();status('Preview stopped.');};
function updateTime(){if(source!=='recording')return;const duration=Number.isFinite(video.duration)?video.duration:0;$('timeline').max=duration;$('timeline').value=video.currentTime;$('timestamp').textContent=video.currentTime.toFixed(2)+' / '+duration.toFixed(2)+' s';}
video.ontimeupdate=updateTime;
video.addEventListener('resize',()=>{if(source==='share'&&!frozen&&video.videoWidth&&video.videoHeight){size(video.videoWidth,video.videoHeight);measure();}});
video.onloadedmetadata=()=>{updateTime();if(source==='none')return;if(video.videoWidth)size(video.videoWidth,video.videoHeight);controls();};
$('file').onchange=async()=>{const file=$('file').files[0];if(!file)return;stop();const id=revision;url=URL.createObjectURL(file);try{if(file.type.startsWith('image/')){const image=new Image();image.src=url;await image.decode();if(id!==revision)return;source='image';size(image.naturalWidth,image.naturalHeight);drawRotated(frame,image,rotation,sourceWidth,sourceHeight);frozen=true;status('Saved image ready for annotation.');}else{source='recording';video.src=url;await video.play();if(id!==revision)return;status('Saved recording playing locally.');}controls();}catch(e){if(id===revision){stop();status(e.message);}}finally{$('file').value='';}};
function freezeFrame(){practice?.pause();if(!video.videoWidth||source==='none'||video.seeking)return;if(source==='recording')video.pause();size(video.videoWidth,video.videoHeight);drawRotated(frame,video,rotation,sourceWidth,sourceHeight);frozenTime=savedFrameTime(source,video.currentTime);frozen=true;status('Frozen frame. Draw or analyze a saved recording.');controls();}
$('freeze').onclick=freezeFrame;
function seek(t){if(source!=='recording'||!Number.isFinite(video.duration))return;video.pause();resetReview();const target=Math.max(0,Math.min(video.duration,t));if(Math.abs(target-video.currentTime)<.001&&!video.seeking){freezeFrame();return;}frozen=false;frozenTime=null;controls();video.currentTime=target;}
video.onseeked=()=>{if(source==='recording'){freezeFrame();updateTime();}};
$('timeline').onchange=()=>seek(Number($('timeline').value));$('back-frame').onclick=()=>seek(video.currentTime-1);$('forward-frame').onclick=()=>seek(video.currentTime+1);
$('resume').onclick=()=>{if(source==='image')return;resetReview();frozen=false;drawing=false;point=null;if(video.videoWidth&&video.videoHeight)size(video.videoWidth,video.videoHeight);video.play().catch(e=>status(e.message));status('Preview resumed.');controls();};
$('clear').onclick=()=>ctx.clearRect(0,0,ink.width,ink.height);
function xy(e){const b=ink.getBoundingClientRect(),scale=Math.min(b.width/ink.width,b.height/ink.height),left=b.left+(b.width-ink.width*scale)/2,top=b.top+(b.height-ink.height*scale)/2;return [Math.max(0,Math.min(ink.width,(e.clientX-left)/scale)),Math.max(0,Math.min(ink.height,(e.clientY-top)/scale))];}
ink.onpointerdown=e=>{if(!frozen)return;ink.setPointerCapture(e.pointerId);drawing=true;point=xy(e);};
ink.onpointermove=e=>{if(!drawing||!point)return;const p=xy(e);ctx.strokeStyle='#ffd24a';ctx.lineWidth=Math.max(3,ink.width/300);ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();ctx.moveTo(...point);ctx.lineTo(...p);ctx.stroke();point=p;};
ink.onpointerup=ink.onpointercancel=ink.onlostpointercapture=()=>{drawing=false;point=null;};
practice=attachPractice({video,screen,canRun:()=>source==='share'&&!frozen&&!!stream&&shareSurface==='window'&&shareState==='ready',rotation:()=>rotation});window.addEventListener('pagehide',stop);controls();fitPreview();
$('recognize').onclick=async()=>{
 if(!frozen||!['image','recording'].includes(source)||reviewPending||video.seeking)return;
 const version=frameVersion,time=frozenTime,width=frame.width,height=frame.height;reviewPending=true;controls();status('Sending selected frame to Vercel for temporary card review.');
 try{
  const encode=(type,quality)=>new Promise(resolve=>frame.toBlob(resolve,type,quality));
  let blob=await encode('image/png');
  if(blob&&blob.size>4000000)blob=await encode('image/jpeg',.94);
  if(!blob)throw Error('Could not encode saved frame.');
  if(blob.size>4000000)throw Error('Selected frame exceeds the 4 MB hosted limit. Reduce the source resolution or select a smaller window.');
  if(version!==frameVersion)return;
  const provenance=await digestFrame(blob,width,height);
  if(version!==frameVersion)return;
  const response=await fetch('/api/review-frame',{method:'POST',headers:{'Content-Type':blob.type||'image/png'},body:blob});
  const result=await response.json();if(version!==frameVersion)return;
  if(!response.ok)throw Error(result.error||'Review failed.');
  assertFrameProvenance(result.input_provenance,provenance);
  const text=slots=>slots.map(c=>c?.candidate??(c?'?':'–')).join(' ');
  const overlay=$('review-overlay');overlay.replaceChildren();
  for(const value of ['UNVERIFIED REVIEW', 'Hand: '+text(result.hole_slots), 'Board: '+text(result.board_slots),'Street: '+(result.street_candidate||'?'),'Pot: '+(result.number_candidates?.pot?.candidate?.display||'?')]){
   const line=document.createElement('div');line.textContent=value;overlay.append(line);
  }
  if(result.quality?.duplicate_card_candidates||result.quality?.noncontiguous_board){const line=document.createElement('div');line.textContent='Conflicting candidates: verify cards';overlay.append(line);}
  lastReview={...result,recording_time_seconds:time};populateVerification(lastReview);$('export-review').disabled=false;overlay.hidden=false;$('review-result').textContent=JSON.stringify(lastReview,(key,value)=>key==='png_base64'?'[crop image available in downloaded JSON]':value,2);$('review-result').hidden=false;
  status('Candidate recognition complete. Confirm all readings manually.');
 }catch(e){if(version===frameVersion)status(e.message);}
 finally{reviewPending=false;controls();}
};

$('export-review').onclick=()=>{if(!lastReview)return;const url=URL.createObjectURL(new Blob([JSON.stringify(lastReview,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='pokerist-frame-review.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};

function populateVerification(result){
 const area=$('verify-fields');area.replaceChildren();verifiedReview=null;$('export-verified').disabled=true;
 const invalidate=()=>{cancelReviewEquity();verifiedReview=null;$('export-verified').disabled=true;$('verify-status').textContent='Unconfirmed edits';};
 const defaults=reviewSlotDefaults(result),obs=result.table_observation||{};
 const fields=[];
 for(const [group,count] of [['hole',2],['board',5]])for(let i=0;i<count;i++){
  const key=group+'.'+i,slot=result[group+'_slots']?.[i];
  fields.push({key,label:(group==='hole'?'Hole ':'Board ')+(i+1),value:defaults[key],choices:(slot?.saved_card_choices||[]).map(c=>({value:c.candidate,description:c.votes+' alternate readings'}))});
 }
 fields.push({key:'street',label:'Street',value:result.street_candidate||'',options:['Preflop','Flop','Turn','River']});
 const names={hero:'Your',left:'Left',upper_left:'Upper-left',upper_right:'Upper-right',right:'Right'};
 for(const key of ['pot',...Object.keys(names)]){
  const o=result.number_candidates?.[key]||{},conflict=o.saved_line_status==='conflicting readings';
  fields.push({key,label:key==='pot'?'Pot':names[key]+' stack',value:conflict?'':o.candidate?.display||'',
   detail:o.saved_line_status||'',
   choices:(o.saved_amount_choices||[]).map(c=>({value:c.candidate.display,description:c.sources.join(', ')+(c.candidate.approximate?' · rounded':'')}))});
 }
 for(const key of Object.keys(names))fields.push({key:'bet.'+key,label:names[key]+' visible bet',value:obs.seats?.[key]?.bet?.display||''});
 fields.push({key:'dealer',label:'Dealer',value:obs.dealer?.candidate||'',options:Object.keys(names)},
             {key:'turn',label:'Turn cue',value:obs.turn_candidate||'',options:Object.keys(names)});
 for(const f of fields){
  const wrap=document.createElement('div'),label=document.createElement('label'),input=document.createElement(f.options?'select':'input');
  wrap.className='saved-review-field';label.textContent=f.label;input.dataset.field=f.key;input.autocomplete='off';
  if(f.options)for(const v of ['',...f.options]){const option=document.createElement('option');option.value=v;option.textContent=v||'Unknown';input.append(option);}
  input.value=f.value;input.addEventListener('input',invalidate);label.append(input);wrap.append(label);
  const evidence=result.saved_field_evidence?.[f.key];
  if(evidence?.png_base64&&typeof evidence.png_base64==='string'&&evidence.png_base64.length<500000&&/^[A-Za-z0-9+/]+={0,2}$/.test(evidence.png_base64)){
   const im=document.createElement('img');im.className='saved-evidence-crop';im.alt='Source crop for '+f.label;im.src='data:image/png;base64,'+evidence.png_base64;im.loading='lazy';wrap.append(im);
  }
  if(evidence?.components){
   for(const kind of ['rank','suit']){
    const options=evidence.components[kind]||[];if(!options.length)continue;
    const line=document.createElement('small');line.className='hint';line.textContent=(kind==='rank'?'Rank':'Suit')+' evidence (select only after checking crop)';wrap.append(line);
    const buttons=document.createElement('div');buttons.className='review-candidate-choices';
    for(const option of options){const button=document.createElement('button');button.type='button';button.textContent=option.label;button.title='Template distance '+option.distance;button.onclick=()=>{try{input.value=selectReviewComponent(input.value,kind,option.label);invalidate();}catch(e){$('verify-status').textContent=e.message;}};buttons.append(button);}wrap.append(buttons);
   }
  }
  if(f.detail){const detail=document.createElement('small');detail.className='hint';detail.textContent=f.detail;wrap.append(detail);}
  if(f.choices?.length){
   const list=document.createElement('div');list.className='review-candidate-choices';
   const seen=new Set();
   for(const choice of f.choices){
    if(seen.has(choice.value))continue;seen.add(choice.value);
    const btn=document.createElement('button');btn.type='button';btn.textContent=choice.value;btn.title=choice.description;
    btn.onclick=()=>{input.value=choice.value;invalidate();};list.append(btn);
   }
   const caption=document.createElement('small');caption.className='hint';caption.textContent='Candidate alternatives (select, then confirm against image)';wrap.append(caption,list);
  }
  area.append(wrap);
 }
 $('verify-status').textContent='Confirm the visible fields. Use A? or ?s for partial cards, ? for unreadable cards, - for empty slots. Partial readings can be exported.';$('verify-panel').hidden=false;
}
$('confirm-review').onclick=()=>{try{const values=Object.fromEntries([...$('verify-fields').querySelectorAll('[data-field]')].map(e=>[e.dataset.field,e.value]));verifiedReview={source:'saved frame',recording_time_seconds:lastReview?.recording_time_seconds??null,corrected:validateReview(values),raw:lastReview};$('verify-status').textContent='Corrected readings confirmed. Blank fields remain unknown.';$('export-verified').disabled=false;cancelReviewEquity();$('review-equity').hidden=!(verifiedReview.corrected.hole&&verifiedReview.corrected.board);$('review-opponents').value='';}catch(e){verifiedReview=null;$('export-verified').disabled=true;$('verify-status').textContent=e.message;}};
$('export-verified').onclick=()=>{if(!verifiedReview)return;const url=URL.createObjectURL(new Blob([JSON.stringify(verifiedReview,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='pokerist-verified-review.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};

$('review-opponents').onchange=()=>{$('calculate-review').disabled=!$('review-opponents').value||!verifiedReview;if(reviewWorker){reviewWorker.terminate();reviewWorker=null;}$('review-equity-result').textContent='';};
$('calculate-review').onclick=()=>{if(!verifiedReview||!frozen||!['image','recording'].includes(source))return;try{const input=reviewEquityInput(verifiedReview,Number($('review-opponents').value));if(reviewWorker)reviewWorker.terminate();const version=frameVersion,record=verifiedReview;const worker=new Worker('./worker.js',{type:'module'});reviewWorker=worker;$('calculate-review').disabled=true;$('review-equity-result').textContent='Evaluating confirmed saved cards…';const finish=()=>{worker.terminate();if(reviewWorker===worker){reviewWorker=null;$('calculate-review').disabled=!$('review-opponents').value;}};worker.onmessage=({data})=>{if(version===frameVersion&&record===verifiedReview&&reviewWorker===worker){const r=data.result;$('review-equity-result').textContent=data.error?data.error:(r.madeHand||'Preflop')+' · showdown equity '+(100*r.equity).toFixed(1)+'% · '+r.samples.toLocaleString()+' '+(r.exact?'exact combinations':'sampled deals');}finish();};worker.onerror=()=>{if(reviewWorker===worker)$('review-equity-result').textContent='Review simulation failed.';finish();};worker.postMessage({id:version,input});}catch(e){$('review-equity-result').textContent=e.message;}};
