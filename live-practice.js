import {parseCards} from './quick-input.js';
// Null is an explicitly empty slot. Missing, sparse and malformed slots are not empty.
export function validSlots(slots,length){
 return Array.isArray(slots)&&slots.length===length&&Array.from({length},(_,i)=>{
  if(!Object.hasOwn(slots,i))return false;
  const s=slots[i];
  return s===null||!!(s&&typeof s==='object'&&!Array.isArray(s)&&Object.hasOwn(s,'candidate')&&(s.candidate===null||typeof s.candidate==='string'&&/^[2-9TJQKA][cdhs]$/.test(s.candidate)));
 }).every(Boolean);
}
export function freshBetValue(state,seat,street,now){
 const b=state?.seats?.[seat];
 return b?.observed&&state.street===street&&!state.boundary&&!state.uncertain&&observationAge(b.lastSeen,now,5000).fresh?b.value:undefined;
}
export function currentNumericSample(previous,result,state,priorState,{capturedAt,now,sampled=false}={}){
 if(!observationAge(capturedAt,now,5000).fresh)return null;
 // A street or hand transition invalidates all earlier OCR, even if recent.
 if(!state?.street||state.boundary||state.uncertain||state.street!==result?.street_candidate)return null;
 const changed=state.generation!==priorState?.generation;
 if(sampled)return {at:capturedAt,table:{...result.table_observation,pot:result.number_candidates?.pot?.candidate}};
 return changed?null:previous&&observationAge(previous.at,now,5000).fresh?previous:null;
}

export function candidateCards(result){
 const holes=result?.hole_slots,board=result?.board_slots;
 if(!validSlots(holes,2)||!validSlots(board,5)||!result?.street_candidate||result.quality?.duplicate_card_candidates||result.quality?.noncontiguous_board||result.quality?.unrecognized_visible_cards)return null;
 const h=holes.map(x=>x?.candidate),b=board.filter(Boolean).map(x=>x?.candidate);
 if(h.some(x=>!x)||b.some(x=>!x)||![0,3,4,5].includes(b.length))return null;
 if(board.slice(0,b.length).some(x=>!x)||board.slice(b.length).some(Boolean))return null;
 if(({0:'Preflop',3:'Flop',4:'Turn',5:'River'})[b.length]!==result.street_candidate)return null;
 try{const hole=parseCards(h.join(' ')),cards=b.length?parseCards(b.join(' ')):[];if(hole.length!==2||new Set([...hole,...cards]).size!==hole.length+cards.length)return null;return {hole,board:cards,labels:{hole:h,board:b},key:JSON.stringify([hole,cards])};}catch{return null;}
}
export function stableReading(prev,candidate,now){
 if(!Number.isFinite(now)||now<0)return {key:null,count:0,stable:null,last:null};
 if(prev&&Number.isFinite(prev.last)&&now<=prev.last)return prev;
 if(!candidate)return {key:null,count:0,stable:null,last:now};
 const count=prev?.key===candidate.key&&now-prev.last<=6000?prev.count+1:1;
 return {key:candidate.key,count,stable:count>=2?candidate:null,last:now};
}
export function practiceInput(candidate,opponents){
 if(!candidate||!Number.isInteger(opponents)||opponents<1||opponents>8)throw Error('Stable cards and known opponent count required.');
 return {hole:candidate.hole,board:candidate.board,opponents,styles:Array(opponents).fill('random'),iterations:5000,seed:42};
}

export const CARD_MEMORY_MS=5000;
const validCard=x=>typeof x==='string'&&/^[2-9TJQKA][cdhs]$/i.test(x)?x[0].toUpperCase()+x[1].toLowerCase():null;
const freshSlot=()=>({value:null,count:0,confirmed:false,lastSeen:null,misses:0});
// Display-only memory: only repeated raw readings can seed it. A carried
// card never becomes a fresh reading or refreshes its own expiration.
export function updateCardMemory(previous,result,now,{candidateFirst=false}={}){
 if(!Number.isFinite(now)||now<0)return null;
 if(previous&&now<=previous.last)return previous;
 const groups=[result?.hole_slots,result?.board_slots];
 if(!validSlots(groups[0],2)||!validSlots(groups[1],5))return null;
 const raw=groups.flat(),values=raw.map(x=>validCard(x?.candidate));
 const observed=values.filter(Boolean);
 const duplicate=new Set(observed).size!==observed.length||!!result.quality?.duplicate_card_candidates;
 let old=previous&&now>=previous.last&&now-previous.last<=CARD_MEMORY_MS?previous:null;
 const boardVisible=groups[1].some(Boolean);
 const holeVisible=groups[0].some(Boolean);
 // Clear on a board reset, a conflicting recognized identity or invalid deck.
 // Even one contradictory card can indicate a new hand or alignment change.
 if(old&&((old.boardVisible&&!boardVisible)||duplicate||values.some((v,i)=>v&&(old.slots[i]?.confirmed||candidateFirst&&old.slots[i]?.value)&&old.slots[i].value!==v)))old=null;
 const slots=values.map((v,i)=>{
  const prior=old?.slots[i]||freshSlot();
  const groupVisible=i<2?holeVisible:boardVisible;
  if(duplicate||!groupVisible)return freshSlot();
  if(v){
   const same=prior.value===v&&now-prior.lastSeen<=CARD_MEMORY_MS;
   const count=same?prior.count+1:1;
   return {value:v,count,confirmed:count>=2,lastSeen:now,misses:0};
  }
  if((prior.confirmed||candidateFirst&&prior.value)&&now-prior.lastSeen<=CARD_MEMORY_MS&&prior.misses<3)return {...prior,misses:prior.misses+1};
  return freshSlot();
 });
 const carried=[];
 // Only recover an isolated loss with a matching directly read peer in the
 // same card group. Do not resurrect both hero cards or an entire board.
 for(const [start,end] of [[0,2],[2,7]]){
  const missing=[];
  for(let i=start;i<end;i++)if(!values[i]&&(slots[i].confirmed||candidateFirst&&slots[i].value))missing.push(i);
  const anchor=values.slice(start,end).some((v,j)=>v&&(old?.slots[start+j]?.confirmed||candidateFirst&&old?.slots[start+j]?.value)&&old.slots[start+j].value===v);
  if(!duplicate&&anchor&&missing.length===1){
   const i=missing[0],v=slots[i].value;
   if(!observed.includes(v)&&!carried.some(j=>slots[j].value===v))carried.push(i);
  }
 }
 const display=raw.map((x,i)=>carried.includes(i)?{candidate:slots[i].value,cached:true,ageMs:now-slots[i].lastSeen}:x);
 const board=display.slice(2),count=board.filter(Boolean).length;
 const street=board.slice(0,count).every(Boolean)&&board.slice(count).every(x=>!x)?({0:'Preflop',3:'Flop',4:'Turn',5:'River'})[count]||null:null;
 // A complete independently repeated raw deck is observation evidence.
 // Keep it separate from the transient simulation's stable-reading gate.
 // It cannot survive an identity conflict, whole-board reset or full
 // disappearance of hero cards, nor be renewed by carried values.
 const direct=candidateCards(result);
 const complete=direct&&values.every((v,i)=>!raw[i]||v&&slots[i].confirmed);
 const confirmedDeck=holeVisible&&!duplicate?(complete?{key:direct.key,at:now}:old?.confirmedDeck||null):null;
 const candidateDeck=holeVisible&&!duplicate?(direct?{key:direct.key,at:now}:old?.candidateDeck||null):null;
 return {slots,last:now,boardVisible,holeVisible,carried,displayHole:display.slice(0,2),displayBoard:board,displayStreet:street,confirmedDeck,candidateDeck};
}

// The capture clock, not response arrival, determines the age of an observation.
export function observationAge(capturedAt,now,maxAge=10000){
 if(!Number.isFinite(capturedAt)||!Number.isFinite(now)||capturedAt<0||now<capturedAt)return {ageMs:null,fresh:false};
 const ageMs=now-capturedAt;return {ageMs,fresh:ageMs<=maxAge};
}


export const BET_SEATS=Object.freeze(['hero','left','upper_left','upper_right','right']);
const streets=['Preflop','Flop','Turn','River'];
const blank=()=>({value:0,observed:false,approximate:false,pending:null,warning:null,lastSeen:null,stack:null,source:'initial'});
const seats=()=>Object.fromEntries(BET_SEATS.map(s=>[s,blank()]));
export function createBetMemory(){return {street:null,hole:null,dealer:null,boundary:null,last:null,generation:0,uncertain:true,closedRounds:[],seats:seats(),status:'Waiting for round confirmation'};}
function streetOf(r){
 const b=r?.board_slots;
 if(!validSlots(b,5)||r.quality?.duplicate_card_candidates||r.quality?.noncontiguous_board)return null;
 const n=b.filter(Boolean).length,s=({0:'Preflop',3:'Flop',4:'Turn',5:'River'})[n];
 return s===r.street_candidate&&b.slice(0,n).every(Boolean)&&!b.slice(n).some(Boolean)?s:null;
}
function holeOf(r){
 const h=r?.hole_slots;
 if(!validSlots(h,2))return null;
 const a=h.map(c=>c?.candidate);
 return a.every(x=>typeof x==='string'&&/^[2-9TJQKA][cdhs]$/.test(x))&&a[0]!==a[1]?a.sort().join(' '):null;
}
const fresh=(t,now)=>Number.isFinite(t)&&Number.isFinite(now)&&t>=0&&now>=t&&now-t<=5000;
function amount(c,confidence,minimum=75){
 return c&&Number.isSafeInteger(c.value)&&c.value>=0&&(c.glyph_candidate===true||Number.isFinite(confidence)&&confidence>=minimum)?c:null;
}
function accept(e,b,stack,t,source){
 return {...e,value:b.value,observed:true,approximate:!!b.approximate,stack:stack&&!stack.approximate?stack.value:null,lastSeen:t,pending:null,warning:source==='correction'?'Corrected from repeated lower readings':null,source};
}
// A missing rank is not a missing card. End the observed hero hand only
// after sustained explicit absence of both physical slots. Keep its ledger
// until a subsequent visible hand is established.
export function updateHandPresence(previous,result,at){
 const old=previous||{phase:'waiting',last:null,absentSince:null,absentCount:0,pair:null,street:null,started:false};
 if(!Number.isFinite(at)||at<0||(old.last!==null&&at<=old.last))return old;
 let s={...old,last:at,started:false};
 const slots=result?.hole_slots;
 if(!validSlots(slots,2))return {...s,absentSince:null,absentCount:0,pendingDeal:null};
 const visible=slots.some(Boolean),pair=holeOf(result),street=streetOf(result);
 if(visible){
  const obs=result?.table_observation;
  const dealer=BET_SEATS.includes(obs?.dealer?.candidate)?obs.dealer.candidate:null;
  const changedPair=!!(pair&&old.pair&&pair!==old.pair);
  const dealerChanged=!!(dealer&&old.dealer&&dealer!==old.dealer);
  const postedBlind=Object.values(obs?.seats||{}).some(seat=>
   ['Small blind','Big blind'].includes(seat?.status_candidate)&&!seat.status_reader_conflict&&
   Number.isSafeInteger(seat.bet?.value)&&seat.bet.value>0&&seat.bet_chip_present!==false);
  // Sampling can skip the empty-hole-card animation. A fresh preflop
  // with a different pair and blind/dealer corroboration is a new deal.
  // Without corroboration require two consecutive changed-pair preflops
  // following a postflop street. Never reset on an isolated board dropout.
  const rewind=street==='Preflop'&&old.street&&old.street!=='Preflop';
  const possible=old.phase==='active'&&street==='Preflop'&&changedPair&&(rewind||dealerChanged||postedBlind);
  const count=possible?(old.pendingDeal?.pair===pair?old.pendingDeal.count+1:1):0;
  const rollover=possible&&(postedBlind||dealerChanged||count>=2);
  const newHand=old.phase==='waiting'||rollover||(old.phase==='ended'&&(
    street==='Preflop'||(pair&&old.pair&&pair!==old.pair)));
  const nextStreet=newHand?street:street&&(!old.street||streets.indexOf(street)>=streets.indexOf(old.street))?street:old.street;
  return {...s,phase:'active',started:newHand,absentSince:null,absentCount:0,
    pair:newHand?pair:old.pair||pair,street:nextStreet,
    dealer:newHand?dealer:old.dealer||dealer,
    pendingDeal:possible&&!rollover?{pair,count}:null,
    resetReason:newHand?(rollover?'new preflop deal':'hero hand presence'):null};
 }
 s.pendingDeal=null;
 if(old.phase!=='active')return s;
 // An independent hero turn cue contradicts an apparent empty crop.
 // Do not count these frames toward an end-of-hand reset.
 const obs=result?.table_observation;
 if(obs?.turn_candidate==='hero'||obs?.hero_prompt_panel===true||obs?.seats?.hero?.card_visible_candidate===true)
  return {...s,absentSince:null,absentCount:0};
 const continued=old.absentSince!==null&&at-old.last<=1500;
 const absentSince=continued?old.absentSince:at,absentCount=continued?old.absentCount+1:1;
 return {...s,absentSince,absentCount,phase:absentCount>=3&&at-absentSince>=1000?'ended':'active'};
}

export function updateBetMemory(previous,r,{capturedAt:t,now,ocr=false,hand=null}={}){
 let old=previous||createBetMemory();
 if(!fresh(t,now)||(old.last!==null&&t<=old.last))return old;
 if(hand&&hand.phase!=='active')return {...old,last:t,uncertain:true,status:hand.phase==='ended'?'Hero cards absent; previous hand contributions retained':'Waiting for visible hero cards'};
 if(hand?.started)old={...createBetMemory(),generation:old.generation+1};
 let state={...old,last:t,seats:Object.fromEntries(BET_SEATS.map(s=>[s,{...old.seats[s]}]))};
 const street=streetOf(r),hole=holeOf(r),d=r?.table_observation?.dealer?.candidate,dealer=BET_SEATS.includes(d)?d:null;
 if(!street||(state.street&&(street!=='Preflop'||hand)&&streets.indexOf(street)<streets.indexOf(state.street))){
  state.boundary=null;state.uncertain=true;state.status='Round uncertain; holding prior values';
  for(const e of Object.values(state.seats))e.pending=null;
  return state;
 }
 const newHole=!hand&&street==='Preflop'&&state.street==='Preflop'&&hole&&state.hole&&hole!==state.hole;
 const newDealer=!hand&&street==='Preflop'&&state.street==='Preflop'&&dealer&&state.dealer&&dealer!==state.dealer;
 if(street!==state.street||newHole||newDealer){
  const key=[street,newHole?hole:null,newDealer?dealer:null].join('|'),p=state.boundary;
  state.uncertain=true;
  state.boundary={key,count:p?.key===key&&t-p.last<=6000?p.count+1:1,last:t};
  if(state.boundary.count<2&&!hand?.started){state.status='Checking round change';for(const e of Object.values(state.seats))e.pending=null;return state;}
  const forward=state.street&&streets.indexOf(street)>streets.indexOf(state.street)&&!newHole&&!newDealer;
  const closedRounds=forward?[...(state.closedRounds||[]),{street:state.street,seats:Object.fromEntries(BET_SEATS.map(id=>[id,{...state.seats[id]}]))},...streets.slice(streets.indexOf(state.street)+1,streets.indexOf(street)).map(skipped=>({street:skipped,seats:seats(),skipped:true}))]:[];
  state={...state,street,hole,dealer,boundary:null,generation:state.generation+1,closedRounds,seats:seats()};
 }else{
  state.boundary=null;state.hole=state.hole||hole;state.dealer=state.dealer||dealer;
 }
 state.uncertain=false;
 state.status=state.street+' · tracked candidates';
 if(!ocr)return state;
 for(const id of BET_SEATS){
  const e=state.seats[id],s=r?.table_observation?.seats?.[id],b=s?.bet_chip_present===false?null:amount(s?.bet,s?.bet?.ocr_confidence??s?.bet_confidence);
  const stack=amount(s?.stack,s?.stack?.ocr_confidence??s?.stack_confidence,85);
  if(!b){
   if(!hand||!e.pending||t-e.pending.last>2000)e.pending=null;
   // Check is a zero increment, never a reset to zero. Do not refresh the
   // age of a numerical reading from action text or a missing label.
   e.warning=e.observed?(s?.status_candidate==='Check'?'Check; prior wager retained':'Missing sample; holding last value'):null;
   continue;
  }
  const v=b.value;
  if(v===e.value&&e.observed){e.pending=null;e.warning=null;e.lastSeen=t;if(!b.approximate)e.approximate=false;if(stack&&!stack.approximate)e.stack=stack.value;continue;}
  const p=e.pending,approximate=!!b.approximate;
  const count=p?.value===v&&p.approximate===approximate&&t-p.last<=15000?p.count+1:1;
  const sameStack=stack&&!stack.approximate&&p?.stack===stack.value;
  const stackCount=sameStack?p.stackCount+1:stack&&!stack.approximate?1:0;
  e.pending={value:v,approximate,count,last:t,stack:stack&&!stack.approximate?stack.value:null,stackCount};
  // Exact stack/bet conservation supports an increase, but OCR stack values
  // are themselves candidates. Never use them as an absolute hard limit.
  const supported=e.stack!==null&&stackCount>=2&&!approximate&&!e.approximate&&e.stack+e.value===stack.value+v;
  if(v>e.value||!e.observed){
   const large=v>Math.max(1000,e.value*4),need=large&&!supported?3:2;
   e.warning='Provisional '+v+' ('+count+'/'+need+')';
   if(count>=need)state.seats[id]=accept(e,b,stack,t,'ocr');
  }else{
   // A lower observation is not a negative bet. It is a possible correction
   // or refund. Require stronger repeated evidence, never treat absence as zero.
   const need=supported?3:4;
   e.warning='Disputed: lower reading '+v+' ('+count+'/'+need+')';
   if(count>=need&&!approximate&&(!hand||supported))state.seats[id]=accept(e,b,stack,t,'correction');
  }
 }
 return state;
}
export function interruptBetMemory(state){
 const s=state||createBetMemory();
 return {...s,boundary:null,uncertain:true,status:'Capture interrupted; prior bets retained',
  seats:Object.fromEntries(BET_SEATS.map(id=>[id,{...s.seats[id],pending:null,warning:s.seats[id].observed?'Capture interrupted':null}]))};
}
export function correctTrackedBet(state,seat,value,now){
 if(!BET_SEATS.includes(seat)||!Number.isSafeInteger(value)||value<0||!Number.isFinite(now))throw Error('Enter a nonnegative whole chip amount.');
 const s=state||createBetMemory();
 return {...s,last:Math.max(s.last??0,now),seats:{...s.seats,[seat]:{...blank(),value,observed:true,lastSeen:now,source:'manual',warning:'Manually corrected'}}};
}
export function trackedBetLabel(e){
 if(!e?.observed)return '? (unobserved)';
 return (e.approximate?'≈':'')+e.value.toLocaleString('en-CA')+(e.warning?' *':'');
}

// Snapshot coverage is an inventory of available observations, never a claim
// that the OCR readings are correct. A manual value is explicitly distinguished.
export const SNAPSHOT_FIELDS=Object.freeze([
 ...Array.from({length:2},(_,i)=>'hole.'+i),
 ...Array.from({length:5},(_,i)=>'board.'+i),
 'dealer','turn','pot',...BET_SEATS.flatMap(id=>[id+'.stack',id+'.bet'])
]);
export function snapshotCoverage(result,locks={},fresh=false,numericFresh=false){
 const fields={};
 for(const key of SNAPSHOT_FIELDS){
  if(Object.hasOwn(locks,key)){fields[key]='manual';continue;}
  if(!fresh||!result){fields[key]='unknown';continue;}
  if(key.startsWith('hole.')||key.startsWith('board.')){
   const [group,index]=key.split('.'),slots=result[group+'_slots'];
   const length=group==='hole'?2:5;
   fields[key]=validSlots(slots,length)&&!result.quality?.duplicate_card_candidates&&!result.quality?.noncontiguous_board&&(slots[index]===null||validCard(slots[index]?.candidate))?'candidate':'unknown';
   continue;
  }
  if(key==='dealer'||key==='turn'){
   const v=key==='dealer'?result.table_observation?.dealer?.candidate:result.table_observation?.turn_candidate;
   fields[key]=BET_SEATS.includes(v)?'candidate':'unknown';continue;
  }
  const [seat,kind]=key.split('.');
  const c=key==='pot'?result.number_candidates?.pot?.candidate:result.table_observation?.seats?.[seat]?.[kind];
  fields[key]=numericFresh&&c&&Number.isSafeInteger(c.value)&&c.value>=0?(c.approximate?'approximate':'candidate'):'unknown';
 }
 const counts={manual:0,candidate:0,approximate:0,unknown:0};
 for(const s of Object.values(fields))counts[s]++;
 return {fields,counts,total:SNAPSHOT_FIELDS.length,allPresent:counts.unknown===0,automaticAccuracyVerified:false};
}

// Compare adjacent independently observed snapshots only. A difference can
// corroborate a direct reading or yield a hypothesis, never an exact value.
// No carry across a hand/street change, ambiguous cards, missing exact
// baselines, stack increases, or a nonconserving pot.
export function reconcileSnapshots(previous,current,{potIncludesBets=false,maxAgeMs=1000}={}){
 const unknown=reason=>({status:'unavailable',reason,seats:{}});
 if(!potIncludesBets||!previous||!current)return unknown('No confirmed pot convention or adjacent sample');
 if(!Number.isFinite(previous.at)||!Number.isFinite(current.at)||current.at<=previous.at||current.at-previous.at>maxAgeMs)return unknown('Snapshots not adjacent and fresh');
 const a=previous.result,b=current.result,ca=candidateCards(a),cb=candidateCards(b);
 const da=a?.table_observation?.dealer?.candidate,db=b?.table_observation?.dealer?.candidate;
 if(!ca||!cb||ca.key!==cb.key||a.street_candidate!==b.street_candidate||!BET_SEATS.includes(da)||da!==db)return unknown('Hand or street identity uncertain');
 const exact=c=>c&&Number.isSafeInteger(c.value)&&c.value>=0&&!c.approximate?c.value:null;
 const pa=exact(a.number_candidates?.pot?.candidate),pb=exact(b.number_candidates?.pot?.candidate);
 if(pa===null||pb===null||pb<pa)return unknown('Pot missing, approximate or decreased');
 const seats={};let sum=0;
 for(const id of BET_SEATS){
  const x=a.table_observation?.seats?.[id],y=b.table_observation?.seats?.[id];
  const sa=exact(x?.stack),sb=exact(y?.stack),ba=exact(x?.bet),bb=exact(y?.bet);
  if(sa===null||sb===null||sa<sb)return unknown('Stack missing, approximate or increased');
  const delta=sa-sb;sum+=delta;
  if(!Number.isSafeInteger(sum))return unknown('Chip total outside safe range');
  if(ba===null){seats[id]={status:'unknown',delta};continue;}
  const implied=ba+delta;
  if(!Number.isSafeInteger(implied))return unknown('Chip total outside safe range');
  seats[id]={status:bb===null?'hypothesis':bb===implied?'consistent':'conflict',delta,implied,direct:bb};
 }
 if(sum!==pb-pa)return unknown('Pot change does not equal observed stack decreases');
 return {status:Object.values(seats).some(s=>s.status==='conflict')?'conflict':'consistent',seats,automaticAccuracyVerified:false};
}

// Diagnostic observations belong to exactly one capture. A failed or stale
// OCR result must not make older readings look current.
export function directNumericSnapshot(result,status,capturedAt,now){
 if(status!=='sampled'||!observationAge(capturedAt,now,1000).fresh||!result?.table_observation?.seats)return null;
 return {...result.table_observation,pot:result.number_candidates?.pot?.candidate};
}

// Retained history is display evidence, not a newly observed exact wager.
export function retainedRoundBet(state,id,street){
 const e=state?.seats?.[id];
 return e?.observed&&state.street===street&&!state.boundary&&!state.uncertain?e:undefined;
}
export function observedHandCommitment(state,id){
 if(!BET_SEATS.includes(id)||!state?.street)return null;
 const rounds=[...(state.closedRounds||[]).map(r=>r.seats[id]),state.seats[id]];
 const observed=rounds.filter(e=>e?.observed);
 if(!observed.length)return null;
 const value=observed.reduce((sum,e)=>sum+e.value,0);
 if(!Number.isSafeInteger(value))return null;
 return {value,observedRounds:observed.length,rounds:rounds.length,approximate:observed.some(e=>e.approximate),complete:false};
}

// Display-only observations. A missing or contradictory frame never overwrites
// the last reading. Nothing here upgrades evidence for decision calculations.
export function updateDisplayEvidence(previous,result,state,prior,{at,sampled=false,hand=null}={}){
 if(!Number.isFinite(at)||at<0||(previous&&at<=previous.at))return previous;
 let fields={...(previous?.fields||{})};
 const changed=state?.generation!==prior?.generation;
 if(hand?.started)fields={};
 else if(changed&&prior?.street){
  if(!hand&&(state.street==='Preflop'||!state.closedRounds?.length))fields={};
  else for(const k of Object.keys(fields))if(k.endsWith('.bet'))delete fields[k];
 }
 // A completed hand remains visible until the next deal. Ignore new
 // animation/table values while no hero cards are present.
 if(hand&&(hand.phase!=='active'||hand.pendingDeal))return {at,fields};
 const incoming={};
 const obs=result?.table_observation;
 // Save individual readable slots even if a different slot is malformed
 // or duplicated. Do not replace an accepted identity with a duplicate.
 const cardEntries=[];
 for(const [group,length] of [['hole',2],['board',5]]){
  const slots=result?.[group+'_slots'];
  if(!Array.isArray(slots)||slots.length!==length)continue;
  for(let i=0;i<length;i++){
   if(!Object.hasOwn(slots,i))continue;
   const slot=slots[i],key=group+'.'+i;
   cardEntries.push({key,slot,value:validCard(slot?.candidate)});
  }
 }
 const counts=new Map();
 for(const {value} of cardEntries)if(value)counts.set(value,(counts.get(value)||0)+1);
 for(const {key,slot,value} of cardEntries){
  if(value){
   const existing=fields[key]?.value===value;
   const elsewhere=Object.entries(fields).some(([k,e])=>k!==key&&/^(hole|board)\./.test(k)&&e.value===value);
   if(existing||counts.get(value)===1&&!elsewhere)incoming[key]=value;
  }else if(slot===null&&!fields[key])incoming[key]=null;
 }
 if(result?.street_candidate&&!state?.uncertain)incoming.street=result.street_candidate;
 if(BET_SEATS.includes(obs?.turn_candidate))incoming.turn=obs.turn_candidate;
 for(const id of BET_SEATS){
  const s=obs?.seats?.[id];
  if(s?.status_candidate)incoming[id+'.status']=s.status_candidate;
  if(s?.participation_candidate)incoming[id+'.participation']=s.participation_candidate;
  if(s?.card_visible_candidate===true)incoming[id+'.cards']='Visible';
 }
 if(BET_SEATS.includes(obs?.dealer?.candidate))incoming.dealer=obs.dealer.candidate;
 if(sampled){
  const put=(key,c)=>{if(c&&Number.isSafeInteger(c.value)&&c.value>=0)incoming[key]={value:c.value,approximate:!!c.approximate};};
  put('pot',result?.number_candidates?.pot?.candidate);
  for(const id of BET_SEATS){put(id+'.stack',obs?.seats?.[id]?.stack);}
 }
 for(const id of BET_SEATS){
  const e=state?.seats?.[id];
  if(e?.observed)incoming[id+'.bet']={value:e.value,approximate:!!e.approximate,retainedAt:e.lastSeen};
 }
 for(const [key,value] of Object.entries(incoming)){
  const old=fields[key],numeric=value!==null&&typeof value==='object';
  const v=numeric?value.value:value,approximate=numeric&&value.approximate;
  const seen=numeric&&Number.isFinite(value.retainedAt)?value.retainedAt:at;
  if(key.endsWith('.status')&&old?.value==='Fold'&&v!=='Fold')continue;
  if(!old||old.value===null||key.endsWith('.bet')||key==='turn'||(hand&&/^(hole|board)\./.test(key)&&validCard(v)&&old.value!==v)){
   fields[key]={value:v,approximate,seen,votes:key.endsWith('.bet')?2:old?.value===v?old.votes+1:1,pending:null};
  }else if(old.value===v&&old.approximate===approximate){
   fields[key]={...old,seen,votes:old.votes+1,pending:null};
  }else{
   const pending=old.pending?.value===v&&old.pending?.approximate===approximate&&at-old.pending.at<=3000?old.pending.votes+1:1;
   fields[key]=pending>=2?{value:v,approximate,seen,votes:pending,pending:null}:{...old,pending:{value:v,approximate,votes:pending,at}};
  }
 }
 return {at,fields};
}
export function displayEvidenceValues(memory,now){
 const values={},details={};
 for(const [key,e] of Object.entries(memory?.fields||{})){
  values[key]=e.value;
  const age=observationAge(e.seen,now,1000);
  details[key]={...e,ageMs:age.ageMs,state:e.pending?'disputed':!age.fresh?'last seen':e.votes<2?'provisional':'repeated'};
 }
 return {values,details};
}
// Count only positive/explicit negative participation evidence. Unknown seats
// are reported as a range; absence of a red card back is not proof of a fold.
export function observedOpponentRange(result,locks={},actions=null){
 const active=new Set(['Playing','Check','Call','Raise','Bet','All-in','Big blind','Small blind','Ante','Participation evidence']);
 const inactive=new Set(['Fold','Folded','Sat out','Left table','Empty seat']);
 const participants=[],excluded=[],unknown=[];
 for(const id of BET_SEATS.filter(id=>id!=='hero')){
  const s=result?.table_observation?.seats?.[id];
  const manual=[locks[id+'.status'],locks[id+'.participation']].filter(v=>active.has(v)||inactive.has(v));
  const evidence=manual.length?manual:[s?.status_candidate,s?.participation_candidate,s?.card_visible_candidate===true?'Participation evidence':null,s?.turn_candidate===true?'Participation evidence':null];
  let yes=evidence.some(v=>active.has(v)),no=evidence.some(v=>inactive.has(v));
  // An explicit accepted fold is terminal for the observed hand, unlike
  // a missing label or a dimmed avatar.
  if(!manual.length&&actions?.seats?.[id]?.action==='Fold'){excluded.push(id);continue;}
  if(!manual.length&&s?.status_candidate==='Fold'&&!s.status_reader_conflict){excluded.push(id);continue;}
  if(!manual.length){
   const appearance=result?.seat_evidence?.seats?.[id]?.avatar_appearance?.candidate;
   // A colored avatar alone is not proof of participation: a newly joined
   // player may be waiting for the next deal. Card backs/status/turn support it.
   // A blue default avatar is not the same as a dimmed player.
   if(appearance==='dimmed'||appearance==='empty')no=true;
  }
  (yes&&!no?participants:no&&!yes?excluded:unknown).push(id);
 }
 return {min:participants.length,max:participants.length+unknown.length,participants,excluded,unknown};
}

// Read-only field inventory: no assumed pot convention, missing bets are not
// zero, and retained readings remain explicitly historical.
export function observationSummary(result,locks,memory,now,fresh,numericFresh,actions=null){
 const range=observedOpponentRange(fresh?result:null,locks,actions);
 const history=displayEvidenceValues(memory,now);
 const choose=(key,raw)=>{
  if(Object.hasOwn(locks,key))return {value:locks[key],source:'manual'};
  if(raw&&Number.isSafeInteger(raw.value)&&raw.value>=0)return {value:raw.value,source:raw.approximate?'approximate candidate':'current candidate'};
  const old=history.details[key];
  return old&&Number.isSafeInteger(old.value)&&old.value>=0?{value:old.value,source:'last observed'}:null;
 };
 const pot=choose('pot',fresh&&numericFresh?result?.number_candidates?.pot?.candidate:null);
 const stakes=BET_SEATS.map(id=>({id,stack:choose(id+'.stack',fresh&&numericFresh?result?.table_observation?.seats?.[id]?.stack:null),bet:choose(id+'.bet',fresh&&numericFresh?result?.table_observation?.seats?.[id]?.bet:null)}));
 const stackCount=stakes.filter(s=>s.stack!==null).length,betCount=stakes.filter(s=>s.bet!==null).length;
 const visibleBets=BET_SEATS.map(id=>fresh&&numericFresh?result?.table_observation?.seats?.[id]?.bet:null);
 const readable=visibleBets.filter(c=>c&&Number.isSafeInteger(c.value)&&c.value>=0);
 const subtotal=readable.reduce((sum,c)=>sum+c.value,0);
 const visibleWagers=readable.length&&Number.isSafeInteger(subtotal)?{value:subtotal,count:readable.length,approximate:readable.some(c=>!!c.approximate),complete:readable.length===BET_SEATS.length}:null;
 return {range,pot,stakes,stackCount,betCount,visibleWagers};
}

// Conditional random-hand simulations, not a confirmed participant count.
export function observationScenarioCounts(selected,range){
 if(Number.isInteger(selected)&&selected>=1&&selected<=4)return [selected];
 const min=range?.min,max=range?.max;
 if(!Number.isInteger(min)||!Number.isInteger(max)||min<0||max>4||min>max)return [];
 return Array.from({length:Math.max(0,max-Math.max(1,min)+1)},(_,i)=>Math.max(1,min)+i);
}

// Keep last observed actions for display. A persistent action label is not
// a new wager event; a missing label does not imply a different action.
export function updateActionEvidence(previous,result,hand,street,at){
 const old=previous||{at:null,street:null,seats:{}};
 if(!Number.isFinite(at)||at<0||(old.at!==null&&at<=old.at))return old;
 const seats=hand?.started?{}:{...old.seats};
 const allowed=new Set(['Check','Call','Raise','Bet','Fold','Sat out','All-in','Big blind','Small blind','Ante']);
 if(hand?.phase==='active'&&validSlots(result?.hole_slots,2)){
  for(const id of BET_SEATS){
   const s=result?.table_observation?.seats?.[id],action=s?.status_candidate;
   if(!allowed.has(action)||s?.status_reader_conflict)continue;
   if(!result.hole_slots.some(Boolean)&&!(id==='hero'&&action==='Fold'))continue;
   const p=seats[id];
   // Fold remains recorded through subsequent missing/status frames.
   if(p?.action==='Fold'&&action!=='Fold')continue;
   // A lingering same-label animation is not a new action on a new street.
   if(p?.action===action&&p.street!==street)continue;
   seats[id]={action,firstSeen:p?.action===action?p.firstSeen:at,lastSeen:at,street:street||old.street};
  }
 }
 return {at,street:street||old.street,seats};
}
export function heroCardPresence(result){
 if(!validSlots(result?.hole_slots,2))return 'unknown';
 return result.hole_slots.some(Boolean)?'visible':'absent';
}

// Conditional retrospective wager hypothesis. Never promotes an estimate to
// observed chips. A passed turn alone is not proof of a call.
export function observedCallHypothesis(previous,current,previousAt,currentAt){
 if(!previous||!current||!Number.isFinite(previousAt)||!Number.isFinite(currentAt)||currentAt<=previousAt||currentAt-previousAt>1000)return null;
 const street=streetOf(previous);
 if(!street||street!==streetOf(current)||!holeOf(previous)||holeOf(previous)!==holeOf(current))return null;
 const a=previous.table_observation,b=current.table_observation,id=a?.turn_candidate;
 if(!BET_SEATS.includes(id)||!BET_SEATS.includes(b?.turn_candidate)||id===b.turn_candidate)return null;
 const seat=b.seats?.[id],old=a.seats?.[id];
 if(seat?.status_candidate!=='Call'||old?.status_candidate==='Call'||seat?.bet||seat?.bet_reader_conflict||seat?.stack?.value===0)return null;
 // Without a new observed Call there is no safe amount inference. Even
 // here the preceding largest visible bet may be smaller than the true max.
 const candidates=BET_SEATS.filter(k=>k!==id).map(k=>a.seats?.[k]?.bet).filter(c=>c&&Number.isSafeInteger(c.value)&&c.value>0);
 if(!candidates.length)return null;
 const target=candidates.reduce((p,c)=>c.value>p.value?c:p);
 if(old?.bet&&old.bet.value>target.value)return null;
 if(BET_SEATS.some(k=>k!==id&&b.seats?.[k]?.bet?.value>target.value))return null;
 return {seat:id,value:target.value,approximate:!!target.approximate,street,at:currentAt,source:'Call hypothesis · assumes highest visible prior wager was the actual price'};
}

// The ledger starts at zero observed chips. This is an accounting baseline,
 // not proof that a seat has not wagered before capture began.
export function handContributionDisplay(state,id,hand){
 const total=observedHandCommitment(state,id);
 if(total)return {...total,initialized:false};
 if(!BET_SEATS.includes(id)||(!state?.street&&!['active','ended'].includes(hand?.phase)))return null;
 return {value:0,observedRounds:0,rounds:(state.closedRounds?.length||0)+(state.street?1:0),approximate:false,complete:false,initialized:true};
}

// Last observed turn is display evidence, not a fresh action authorization.
export function updateTurnMemory(previous,result,hand,street,at){
 if(!Number.isFinite(at)||at<0||(previous&&at<=previous.at))return previous;
 const obs=result?.table_observation;
 const prior=hand?.started||hand?.phase==='ended'||(street&&previous?.street&&street!==previous.street)?null:previous;
 const seat=obs?.turn_candidate;
 if(hand?.phase!=='ended'&&BET_SEATS.includes(seat))return {seat,seen:at,at,street:street||prior?.street||null};
 if(prior)return {...prior,at};
 return null;
}
export function conditionalDeck(raw,memory,hand,street,now,previousStable=null,{candidateFirst=false}={}){
 const direct=candidateCards(raw);
 if(direct)return {...direct,retained:[]};
 if(hand?.phase!=='active'||!memory||!validSlots(raw?.hole_slots,2)||!validSlots(raw?.board_slots,5)||raw.quality?.duplicate_card_candidates||!memory.carried.length||!observationAge(memory.last,now,1000).fresh)return null;
 if(!street||memory.displayStreet!==street||(raw.street_candidate&&raw.street_candidate!==street))return null;
 const slots=[...raw.hole_slots,...raw.board_slots],retained=[];
 for(const i of memory.carried){
  const c=memory.slots[i];
  if(slots[i]?.candidate||slots[i]?.manual||slots[i]?.manual_conflict||slots[i]?.unknown)continue;
  if(!(c?.confirmed||candidateFirst&&c?.value)||!observationAge(c.lastSeen,now,CARD_MEMORY_MS).fresh)continue;
  slots[i]={candidate:c.value,cached:true};retained.push(i);
 }
 if(!retained.length)return null;
 const candidate=candidateCards({...raw,hole_slots:slots.slice(0,2),board_slots:slots.slice(2),street_candidate:street,
 quality:{...raw.quality,noncontiguous_board:false,unrecognized_visible_cards:0}});
 if(!candidate)return null;
 // Physical absence is less reliable than visible unreadable ink. Only a
 // previously complete same-street deck may support that kind of dropout.
 const original=[...raw.hole_slots,...raw.board_slots];
 const anchor=memory.confirmedDeck||(candidateFirst?memory.candidateDeck:null);
 const anchored=anchor?.key===candidate.key&&observationAge(anchor.at,now,CARD_MEMORY_MS).fresh;
 if(retained.some(i=>original[i]===null)&&previousStable?.key!==candidate.key&&!anchored)return null;
 return {...candidate,retained};
}

// Retain accepted same-street evidence without claiming fresh exact OCR.
export function withRetainedRoundWagers(numeric,state,hand,street){
 if(!numeric||hand?.phase!=='active'||!street||state?.street!==street||state.boundary||state.uncertain)return numeric;
 const seats={...numeric.seats};
 for(const id of BET_SEATS){
  const s=seats[id]||{},e=state.seats[id];
  if(s.bet||s.bet_reader_conflict||!e?.observed||e.pending||!Number.isSafeInteger(e.value)||e.value<0)continue;
  seats[id]={...s,bet:{value:e.value,approximate:!!e.approximate,retained:true}};
 }
 return {...numeric,seats};
}
export function updateHeroAllIn(previous,result,hand,at,sampled){
 if(!Number.isFinite(at)||at<0||(previous&&at<=previous.at))return previous;
 if(hand?.phase!=='active')return null;
 const old=hand.started?null:previous;
 if(!sampled)return old;
 const s=result?.table_observation?.seats?.hero,stack=s?.stack;
 const exact=stack&&!stack.approximate&&Number.isSafeInteger(stack.value)&&stack.value>=0;
 if(exact&&stack.value>0)return null;
 if(!exact)return old;
 const count=(old?.count||0)+1;
 return {at,count,confirmed:!!(old?.confirmed||count>=2||s?.status_candidate==='All-in')};
}

// Cache independent scenario simulations by deck, not by fluctuating seat count.
export function scenarioProgress(cardKey,counts,results){
 if(!cardKey||!Array.isArray(counts)||!counts.length)return {state:'no opponents',equities:[]};
 const equities=counts.map(n=>results.get(n));
 if(equities.some(e=>e===undefined))return {state:'pending',equities};
 if(equities.some(e=>!Number.isFinite(e)||e<0||e>1))return {state:'failed',equities};
 return {state:'ready',equities};
}

// A capture pause is not evidence that both cards disappeared. Restart
// the absence debounce, preserving the hand identity and phase.
export function pauseHandPresence(hand){
 return hand?{...hand,started:false,absentSince:null,absentCount:0}:null;
}

// Record the hero's accepted wager changes independently of action text.
 // A chip delta does not by itself establish whether the action was a call
 // or a raise; preserve the observed facts without naming a guessed action.
export function updateHeroWagerEvidence(previous,prior,next,hand,at){
 const old=hand?.started?null:previous;
 if(hand?.phase!=='active'||!Number.isFinite(at)||next?.uncertain||next?.boundary||!next?.street)return old;
 const b=next.seats?.hero,a=prior?.seats?.hero;
 if(!b?.observed||!Number.isSafeInteger(b.value)||b.value<0||b.lastSeen!==at)return old;
 if(prior?.generation!==next.generation||!a?.observed||a.approximate||b.approximate||b.value<=a.value)return old;
 return {street:next.street,before:a.value,after:b.value,added:b.value-a.value,at};
}

// Observation diagnosis only: distinguish an incomplete displayed deck
// from a deck awaiting independent validation or a calculation.
export function deckObservationStatus({candidate,reading,memory,street,fresh}){
 if(!fresh)return 'Snapshot stale';
 if(candidate)return reading?.stable?.key===candidate.key?(reading.provisional?'Deck candidate available':'Deck validated'):'Waiting for card processing';
 if(memory?.carried?.length){
  if(!street||memory.displayStreet!==street)return 'Retained card · street not confirmed';
  return 'Retained card · deck validation pending';
 }
 return 'Card recognition incomplete';
}

// The private-practice UI may calculate from a complete plausible first read.
 // It is not independently verified: preserve the provenance separately.
export function practiceCandidateReading(previous,candidate,now,{manual=false}={}){
 if(!Number.isFinite(now)||now<0)return null;
 if(!candidate)return null;
 if(previous&&Number.isFinite(previous.last)&&now<previous.last)return previous;
 const same=previous?.key===candidate.key;
 const count=manual?2:same?(now===previous.last?previous.count:previous.count+1):1;
 return {key:candidate.key,count,stable:candidate,last:now,provisional:!manual&&(count<2||!!candidate.retained?.length)};
}

// Hand-level card inventory, independent of short-lived OCR and worker gates.
// A missing crop does not erase a card already read in this hand. New
// cards are never invented, and explicit manual locks override history.
export function handCandidateDeck(raw,memory,hand,locks={}){
 if(hand?.phase!=='active'||!validSlots(raw?.hole_slots,2)||!validSlots(raw?.board_slots,5)||heroCardPresence(raw)!=='visible')return null;
 const fields=memory?.fields||{};
 const retained=[];
 const slots=[...raw.hole_slots,...raw.board_slots].map((s,i)=>{
  const key=i<2?'hole.'+i:'board.'+(i-2);
  if(Object.hasOwn(locks,key))return locks[key]===null?null:{candidate:locks[key],manual:true};
  if(s?.candidate)return s;
  if(s?.manual_conflict)return s;
  const value=validCard(fields[key]?.value);
  if(value){retained.push(i);return {candidate:value,cached:true};}
  return s;
 });
 const board=slots.slice(2),n=board.filter(Boolean).length;
 const street=({0:'Preflop',3:'Flop',4:'Turn',5:'River'})[n];
 if(!street||Object.hasOwn(locks,'street')&&locks.street!==street)return null;
 // A newly visible but unreadable board slot blocks a complete-deck
 // calculation until its identity is supplied, not until an arbitrary timer.
 const known=slots.map(s=>s?.candidate).filter(Boolean);
 const quality={duplicate_card_candidates:new Set(known).size!==known.length,
 noncontiguous_board:board.slice(0,n).some(s=>!s)||board.slice(n).some(Boolean),
 unrecognized_visible_cards:slots.filter(s=>s&&!s.candidate).length};
 const candidate=candidateCards({hole_slots:slots.slice(0,2),board_slots:board,street_candidate:street,quality});
 return candidate?{...candidate,street,retained}:null;
}

// Read the persistent inventory for display; a raw rejected candidate must
// not appear as accepted for one frame and then vanish. Manual values win.
export function displayedCardInventory(memory,locks={}){
 const out={};
 for(const group of ['hole','board'])for(let i=0;i<(group==='hole'?2:5);i++){
  const key=group+'.'+i;
  if(Object.hasOwn(locks,key))out[key]=locks[key];
  else if(Object.hasOwn(memory?.fields||{},key))out[key]=memory.fields[key].value;
 }
 return out;
}
