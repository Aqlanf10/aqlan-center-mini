// Offline cephalometry proposal reference. Research only. No I/O, network, or clinical defaults.
import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';

const finitePoint = p => p != null && Number.isFinite(p.x) && Number.isFinite(p.y);
const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y);
const inside = (p,w,h) => finitePoint(p) && p.x>=-1e-9 && p.y>=-1e-9 && p.x<=w-1+1e-9 && p.y<=h-1+1e-9;
const bindingKeys=['caseId','imageId','revision','sha256'];
const validBinding = b => b && bindingKeys.every(k=>typeof b[k]==='string'&&b[k].length) && /^[a-f0-9]{64}$/.test(b.sha256);
const sameImage=(a,b)=>validBinding(a)&&validBinding(b)&&bindingKeys.every(k=>a[k]===b[k]);

export function geometry({width,height,crop,turns=0,targetWidth=512,targetHeight=512}) {
  const {x,y,w,h}=crop;
  if (![width,height,x,y,w,h,turns,targetWidth,targetHeight].every(Number.isSafeInteger) ||
      x<0 || y<0 || Math.min(w,h,targetWidth,targetHeight)<=0 ||
      x+w>width || y+h>height || turns<0 || turns>3) throw new Error('invalid-geometry');
  const [rw,rh] = turns%2 ? [h,w] : [w,h];
  const s=Math.min(targetWidth/rw,targetHeight/rh), left=(targetWidth-1-s*(rw-1))/2, top=(targetHeight-1-s*(rh-1))/2;
  return Object.freeze({
    resizeScale:s,
    toModel(p) {
      const a=p.x-x,b=p.y-y;
      if (!inside({x:a,y:b},w,h)) return null;
      const [u,v]=[[a,b],[h-1-b,a],[w-1-a,h-1-b],[b,w-1-a]][turns];
      return {x:s*u+left,y:s*v+top};
    },
    toSource(p) {
      if (!inside(p,targetWidth,targetHeight)) return null;
      const u=(p.x-left)/s,v=(p.y-top)/s;
      if (!inside({x:u,y:v},rw,rh)) return null;
      const [a,b]=[[u,v],[v,h-1-u],[w-1-u,h-1-v],[w-1-v,u]][turns];
      return {x:Math.max(x,Math.min(x+w-1,x+a)),y:Math.max(y,Math.min(y+h-1,y+b))};
    }
  });
}

export function proposal({actualImage,proposedImage,candidates,thresholds,transform}) {
  const reject=reason=>({state:'abstained',reason});
  if (!sameImage(actualImage,proposedImage)) return reject('image-mismatch');
  const {minStd,minScore,minGap,radius,maxDisagreement}=thresholds;
  if (![minStd,minScore,minGap,radius,maxDisagreement].every(Number.isFinite) || minStd<=0 || minGap<=0 || radius<=0 || maxDisagreement<0)
    throw new Error('fixture-thresholds-required');
  const picks=[];
  for (const k of ['scoreA','scoreB']) {
    const ranked=candidates.filter(c=>finitePoint(c)&&Number.isFinite(c[k])).sort((a,b)=>b[k]-a[k]);
    const p=ranked[0];
    if (!p) return reject('no-score');
    const original=transform.toSource(p);
    if (!p.fullSupport || !original) return reject('border-or-padding');
    if (!(p.rawStd>=minStd&&Number.isFinite(p.rawStd))) return reject('blank');
    if (p[k]<minScore) return reject('weak');
    const next=ranked.find(q=>distance(p,q)>=radius);
    if (!next || p[k]-next[k]<minGap) return reject('ambiguous');
    picks.push({point:p,original});
  }
  if(distance(picks[0].point,picks[1].point)>maxDisagreement) return reject('disagreement');
  return {state:'suggested-unreviewed',point:picks[0].original,scope:structuredClone(actualImage)};
}

export function acceptForMeasurement({actualImage,first,second,calibration}) {
  if (![first,second].every(q=>q?.state==='clinician-confirmed'&&sameImage(q.scope,actualImage)&&finitePoint(q.point))) return null;
  if (calibration?.state!=='clinician-confirmed' || !sameImage(calibration.scope,actualImage) ||
      calibration.sourceIsotropic!==true || !finitePoint(calibration.a) || !finitePoint(calibration.b) ||
      !Number.isFinite(calibration.mm) || calibration.mm<=0) return null;
  const baseline=distance(calibration.a,calibration.b);
  if (!(baseline>0)) return null;
  const value=distance(first.point,second.point)*calibration.mm/baseline;
  return Number.isFinite(value)?value:null;
}

// A separate labeled denominator: abstentions and non-predictions do not improve overall success.
export function scorePixels(records,tolerance) {
  if(!Number.isFinite(tolerance)||tolerance<0) throw new Error('invalid-tolerance');
  let expected=0,missing=0,abstained=0,accepted=0,within=0,sum=0;
  for(const r of records) {
    if(!finitePoint(r.reference)) continue;
    expected++;
    if(r.proposal?.state==='abstained'){abstained++;continue}
    if(r.proposal?.state!=='suggested-unreviewed'||!finitePoint(r.proposal.point)){missing++;continue}
    const e=distance(r.reference,r.proposal.point);
    accepted++;sum+=e;if(e<=tolerance)within++;
  }
  return {expected,accepted,abstained,missing,coverage:expected?accepted/expected:null,meanAcceptedPx:accepted?sum/accepted:null,successAll:expected?within/expected:null};
}

export function selfTest() {
  const bind={caseId:'synthetic',imageId:'fixture',revision:'1',sha256:'0'.repeat(64)};
  const g=geometry({width:1600,height:800,crop:{x:0,y:0,w:1600,h:800},targetWidth:640,targetHeight:640});
  const center={x:799.5,y:399.5}, c=g.toModel(center);
  assert.ok(distance(c,{x:319.5,y:319.5})<1e-8);
  assert.equal(g.toSource({x:320,y:50}),null);
  assert.ok(Math.abs(distance(g.toModel({x:100,y:300}),g.toModel({x:200,y:300}))-distance(g.toModel({x:100,y:300}),g.toModel({x:100,y:400})))<1e-8);
  for(let turns=0;turns<4;turns++){
    const rot=geometry({width:60,height:70,crop:{x:10,y:20,w:30,h:40},turns});
    const t={x:17.25,y:36.75};
    assert.ok(distance(rot.toSource(rot.toModel(t)),t)<1e-8);
  }
  const item=(x,y,scoreA,scoreB,rawStd=20,fullSupport=true)=>({x,y,scoreA,scoreB,rawStd,fullSupport});
  const args={actualImage:bind,proposedImage:bind,transform:g,thresholds:{minStd:3,minScore:.6,minGap:.1,radius:7,maxDisagreement:4},candidates:[item(300,300,.93,.9),item(301,301,.92,.94),item(350,330,.6,.65)]};
  const p=proposal(args);
  assert.equal(p.state,'suggested-unreviewed');
  assert.equal(proposal({...args,proposedImage:{...bind,caseId:'other'}}).reason,'image-mismatch');
  assert.equal(proposal({...args,proposedImage:{...bind,revision:'later'}}).reason,'image-mismatch');
  assert.equal(proposal({...args,candidates:[item(300,300,.93,.9,0),args.candidates[2]]}).reason,'blank');
  assert.equal(proposal({...args,candidates:[item(300,50,.99,.99),...args.candidates]}).reason,'border-or-padding');
  assert.equal(proposal({...args,candidates:[item(300,300,.93,.61),item(350,330,.61,.93)]}).reason,'disagreement');
  assert.equal(proposal({...args,candidates:[item(300,300,.93,.93),item(350,330,.90,.90)]}).reason,'ambiguous');
  const first={state:'clinician-confirmed',point:{x:1,y:1},scope:bind},second={...first,point:{x:61,y:1}};
  const calibration={state:'clinician-confirmed',scope:bind,sourceIsotropic:true,a:{x:0,y:0},b:{x:40,y:0},mm:20};
  assert.equal(acceptForMeasurement({actualImage:bind,first,second,calibration}),30);
  assert.equal(acceptForMeasurement({actualImage:bind,first:p,second,calibration}),null);
  assert.equal(acceptForMeasurement({actualImage:bind,first,second,calibration:{...calibration,sourceIsotropic:false}}),null);
  assert.equal(acceptForMeasurement({actualImage:bind,first,second,calibration:{...calibration,scope:{...bind,imageId:'wrong'}}}),null);
  assert.deepEqual(scorePixels([{reference:p.point,proposal:p},{reference:p.point,proposal:{state:'abstained'}},{reference:p.point}],2),{expected:3,accepted:1,abstained:1,missing:1,coverage:1/3,meanAcceptedPx:0,successAll:1/3});
  return '19 synthetic assertions passed; no image or clinical data used';
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) console.log(selfTest());
