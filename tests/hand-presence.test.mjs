import test from 'node:test';import assert from 'node:assert/strict';
import {updateHandPresence,updateBetMemory,createBetMemory,observedHandCommitment,updateDisplayEvidence,displayedCardInventory,handCandidateDeck} from '../live-practice.js';
const c=candidate=>({candidate});
const frame=(street='Preflop',holes=[c('As'),c('Kd')],bet=50,dealer='hero')=>({hole_slots:holes,board_slots:['2c','3h','4d','5s','6h'].map((x,i)=>i<({Preflop:0,Flop:3,Turn:4,River:5})[street]?c(x):null),street_candidate:street,quality:{},table_observation:{dealer:{candidate:dealer},seats:{hero:{bet:bet===null?null:{value:bet,ocr_confidence:95}}}}});
test('missing rank is not absence; brief disappearance does not end hand',()=>{
 let h=updateHandPresence(null,frame(),100);assert.equal(h.started,true);
 h=updateHandPresence(h,frame('Preflop',[c(null),c(null)]),200);assert.equal(h.phase,'active');
 h=updateHandPresence(h,frame('Preflop',[null,null]),300);
 h=updateHandPresence(h,frame('Preflop',[null,null]),600);assert.equal(h.phase,'active');
 h=updateHandPresence(h,frame(),800);assert.equal(h.started,false);assert.equal(h.absentCount,0);
});
test('ledger survives a false preflop, skipped street and confirmed disappearance',()=>{
 let h=null,b=createBetMemory();
 function step(r,t){h=updateHandPresence(h,r,t);b=updateBetMemory(b,r,{capturedAt:t,now:t+1,ocr:true,hand:h});}
 step(frame(),100);step(frame(),200);step(frame(),300);
 assert.equal(observedHandCommitment(b,'hero').value,50);
 step(frame('Preflop',[c('As'),c('Kd')],50,'left'),400);assert.equal(b.seats.hero.value,50);
 step(frame('Turn',undefined,100),500);step(frame('Turn',undefined,100),600);step(frame('Turn',undefined,100),700);
 assert.deepEqual(observedHandCommitment(b,'hero'),{value:150,observedRounds:2,rounds:3,approximate:false,complete:false});
 assert.equal(b.closedRounds[1].skipped,true);
 step(frame('Preflop',[null,null],null),800);step(frame('Preflop',[null,null],null),1300);step(frame('Preflop',[null,null],null),1800);
 assert.equal(h.phase,'ended');assert.equal(observedHandCommitment(b,'hero').value,150);
 step(frame('Preflop',[c('Qs'),c('Jh')],null),2000);assert.equal(h.started,true);assert.equal(observedHandCommitment(b,'hero'),null);
});
test('same showdown cards returning after prolonged absence do not reset ledger',()=>{
 let h=updateHandPresence(null,frame('River'),100);
 for(const t of [200,700,1200])h=updateHandPresence(h,frame('River',[null,null]),t);
 assert.equal(h.phase,'ended');h=updateHandPresence(h,frame('River'),1400);assert.equal(h.started,false);assert.equal(h.phase,'active');
});

test('missed deal animation cannot carry previous river into a new preflop with blinds',()=>{
 let h=null,b=createBetMemory(),m=null;
 function step(r,t){const prior=b;h=updateHandPresence(h,r,t);b=updateBetMemory(b,r,{capturedAt:t,now:t+1,ocr:true,hand:h});m=updateDisplayEvidence(m,r,b,prior,{at:t,hand:h,sampled:true});}
 step(frame('River',[c('As'),c('Kd')],35000),100);
 step(frame('River',[c('As'),c('Kd')],35000),200);
 step(frame('River',[c('As'),c('Kd')],35000),300);
 const next=frame('Preflop',[c('Tc'),c('3d')],500,'upper_right');
 next.table_observation.seats.left={status_candidate:'Big blind',bet:{value:1000,approximate:true,ocr_confidence:95}};
 next.table_observation.seats.upper_right={bet:{value:1000,approximate:true,ocr_confidence:95}};
 next.table_observation.hero_call_prompt={candidate:{value:500}};
 step(next,400);
 assert.equal(h.started,true);assert.equal(h.resetReason,'new preflop deal');
 assert.equal(b.street,'Preflop');assert.equal(b.closedRounds.length,0);
 assert.equal(displayedCardInventory(m)['board.0'],null);
 assert.equal(handCandidateDeck(next,m,h).street,'Preflop');
 assert.equal(observedHandCommitment(b,'hero'),null);
 step(next,500);assert.equal(h.started,false);
 assert.equal(observedHandCommitment(b,'hero').value,500);
});
test('same-pair board dropout does not rewind the remembered street or reset hand',()=>{
 let h=updateHandPresence(null,frame('River'),100);
 h=updateHandPresence(h,frame('Preflop'),200);
 assert.equal(h.street,'River');assert.equal(h.started,false);
 h=updateHandPresence(h,frame('River'),300);assert.equal(h.started,false);
});
test('uncorroborated changed preflop after river requires consecutive matching pairs',()=>{
 let h=updateHandPresence(null,frame('River'),100);
 const f=frame('Preflop',[c('Tc'),c('3d')]);
 h=updateHandPresence(h,f,200);assert.equal(h.started,false);assert.equal(h.pendingDeal.count,1);
 h=updateHandPresence(h,f,300);assert.equal(h.started,true);assert.equal(h.street,'Preflop');
});

test('unconfirmed new deal cannot overwrite existing card inventory',()=>{
 const old=frame('River');let h=updateHandPresence(null,old,100),b=createBetMemory();
 let m=updateDisplayEvidence(null,old,b,b,{at:100,hand:h});
 const f=frame('Preflop',[c('Tc'),c('3d')]);
 h=updateHandPresence(h,f,200);
 m=updateDisplayEvidence(m,f,b,b,{at:200,hand:h});
 assert.equal(displayedCardInventory(m)['hole.0'],'As');
 assert.equal(displayedCardInventory(m)['board.0'],'2c');
});
