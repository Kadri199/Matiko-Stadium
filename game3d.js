import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";
import { db } from "./firebase.js";
import { addDoc, collection, limit, onSnapshot, orderBy, query, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
const game=document.body.dataset.game,isPenalty=game==="penalty",$=id=>document.getElementById(id);
// Keep one in-page history entry so the Android phone back button returns
// to the stadium home page instead of closing the app from this game screen.
if(isPenalty){
  history.pushState({penaltyGame:true},"",location.href);
  window.addEventListener("popstate",()=>location.replace("index.html#games"));
}
const scene=new THREE.Scene();scene.background=new THREE.Color(0x8ab6d0);scene.fog=new THREE.Fog(0x8ab6d0,35,100);
const camera=new THREE.PerspectiveCamera(53,1,.1,150);camera.position.set(0,1.55,8.5);camera.lookAt(0,1.3,-15);
const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:"high-performance"});renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.12;$("game3d").appendChild(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xe6f4ff,0x29462c,2));const sun=new THREE.DirectionalLight(0xfff0d5,2.2);sun.position.set(-8,16,9);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);scene.add(sun);
const M=(c,r=.8)=>new THREE.MeshStandardMaterial({color:c,roughness:r});
const green=M(0x287b42),green2=M(0x32894c),lineMat=M(0xffffff),blue=M(0x1765bb),navy=M(0x1b2d48),skin=M(0xb87952),black=M(0x18222a),gold=M(0xe5a52e);
function mesh(geo,mat,x,y,z,parent=scene){const o=new THREE.Mesh(geo,mat);o.position.set(x,y,z);o.castShadow=true;o.receiveShadow=true;parent.add(o);return o}
function bar(a,b,r,material,parent){const d=new THREE.Vector3().subVectors(b,a),o=mesh(new THREE.CylinderGeometry(r,r,d.length(),10),material,0,0,0,parent);o.position.copy(a).add(b).multiplyScalar(.5);o.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),d.normalize());return o}
mesh(new THREE.BoxGeometry(25,.12,52),green,0,-.12,-10);
for(let i=0;i<9;i++)mesh(new THREE.BoxGeometry(25,.012,5.8),i%2?green:green2,0,-.052,-32+i*5.8);
for(const x of [-12.4,12.4])mesh(new THREE.BoxGeometry(.06,.02,44),lineMat,x,-.045,-10);
for(const z of [12,-32])mesh(new THREE.BoxGeometry(25,.02,.06),lineMat,0,-.045,z);
mesh(new THREE.BoxGeometry(16,.02,.06),lineMat,0,-.04,-23);for(const x of [-8,8])mesh(new THREE.BoxGeometry(.06,.02,12),lineMat,x,-.04,-17);
const circle=mesh(new THREE.RingGeometry(3.95,4,.04,80),lineMat,0,-.04,-10);circle.rotation.x=-Math.PI/2;
const gz=-15,gw=9.5,gh=3.3;
for(const x of [-gw/2,gw/2])mesh(new THREE.CylinderGeometry(.07,.07,gh,16),lineMat,x,gh/2,gz);
mesh(new THREE.CylinderGeometry(.07,.07,gw,16),lineMat,0,gh,gz).rotation.z=Math.PI/2;
const netMat=new THREE.MeshBasicMaterial({color:0xf1f6f7,wireframe:true,transparent:true,opacity:.42});
const goalNet=mesh(new THREE.BoxGeometry(gw,gh,2.5,8,5,3),netMat,0,gh/2,gz-1.2);
for(let row=0;row<3;row++)for(let i=0;i<24;i++)mesh(new THREE.SphereGeometry(.13,8,8),M([0xd64c43,0xe8c04b,0xe7edf3,0x438bc2][(i+row)%4]),-11.5+i,2.9+row*.34,-29);
const keeperArmPivots=[];
function person(x,z,keeper=false){const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);const jersey=keeper?gold:blue;
mesh(new THREE.CapsuleGeometry(.34,.62,5,10),jersey,0,1.38,0,g);mesh(new THREE.SphereGeometry(.22,16,12),skin,0,2.05,0,g);mesh(new THREE.SphereGeometry(.225,16,12),black,0,2.17,0,g).scale.set(1,.45,1);
for(const s of [-1,1]){
 if(keeper){
  const arm=new THREE.Group();arm.position.set(s*.3,1.62,0);g.add(arm);keeperArmPivots.push(arm);
  bar(new THREE.Vector3(0,0,0),new THREE.Vector3(s*.16,-.25,.035),.115,jersey,arm);
  bar(new THREE.Vector3(s*.16,-.25,.035),new THREE.Vector3(s*.34,-.5,.09),.095,jersey,arm);
  const glove=mesh(new THREE.BoxGeometry(.2,.16,.13),M(0xf4f5f0),s*.36,-.55,.1,arm);glove.rotation.z=s*.18;
  mesh(new THREE.SphereGeometry(.075,10,8),skin,s*.34,-.49,.09,arm);
 }else{
  bar(new THREE.Vector3(s*.3,1.62,0),new THREE.Vector3(s*.48,1.12,.04),.105,jersey,g);
  mesh(new THREE.SphereGeometry(.1,10,8),skin,s*.48,1.1,.04,g);
 }
 bar(new THREE.Vector3(s*.17,1.05,0),new THREE.Vector3(s*.2,.53,.02),.13,navy,g);bar(new THREE.Vector3(s*.2,.53,.02),new THREE.Vector3(s*.2,.12,-.04),.09,black,g);mesh(new THREE.BoxGeometry(.32,.14,.48),black,s*.2,.08,-.13,g);
}
return g}
const keeper=person(0,gz+.4,true);keeper.scale.setScalar(1.12);
// Classic black-and-white football: white leather sphere with 12 raised black pentagonal panels.
const ballMaterial=new THREE.MeshStandardMaterial({color:0xfafafa,roughness:.72,metalness:0});
const ball=mesh(new THREE.SphereGeometry(.22,48,36),ballMaterial,0,.23,5.15);
const blackPanelMaterial=new THREE.MeshStandardMaterial({color:0x090909,roughness:.78,metalness:0,side:THREE.DoubleSide});
const panelSeamMaterial=new THREE.MeshBasicMaterial({color:0xd8d8d8});
const phi=(1+Math.sqrt(5))/2;
const pentagonCenters=[];
for(const a of [-1,1])for(const b of [-phi,phi]){
  pentagonCenters.push(new THREE.Vector3(0,a,b).normalize());
  pentagonCenters.push(new THREE.Vector3(a,b,0).normalize());
  pentagonCenters.push(new THREE.Vector3(b,0,a).normalize());
}
for(const center of pentagonCenters){
  const reference=Math.abs(center.y)<.9?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0);
  const tangentU=new THREE.Vector3().crossVectors(reference,center).normalize();
  const tangentV=new THREE.Vector3().crossVectors(center,tangentU).normalize();
  const angularRadius=.365,patchRadius=.2222,points=[];
  const centerPoint=center.clone().multiplyScalar(patchRadius);
  for(let k=0;k<5;k++){
    const angle=-Math.PI/2+k*Math.PI*2/5;
    const direction=center.clone().multiplyScalar(Math.cos(angularRadius))
      .addScaledVector(tangentU,Math.sin(angularRadius)*Math.cos(angle))
      .addScaledVector(tangentV,Math.sin(angularRadius)*Math.sin(angle)).normalize();
    points.push(direction.multiplyScalar(patchRadius));
  }
  const vertices=[];
  for(let k=0;k<5;k++){
    const next=(k+1)%5;
    vertices.push(...centerPoint.toArray(),...points[k].toArray(),...points[next].toArray());
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
  geometry.computeVertexNormals();
  mesh(geometry,blackPanelMaterial,0,0,0,ball);
  const seamPoints=points.concat([points[0]]).map(v=>v.clone().multiplyScalar(1.003));
  const seamCurve=new THREE.CatmullRomCurve3(seamPoints);
  mesh(new THREE.TubeGeometry(seamCurve,30,.0018,5,false),panelSeamMaterial,0,0,0,ball);
}
const groundShadow=mesh(new THREE.CircleGeometry(.35,24),new THREE.MeshBasicMaterial({color:0x07160b,transparent:true,opacity:.3}),0,-.045,5.15);groundShadow.rotation.x=-Math.PI/2;
const aimMat=new THREE.MeshBasicMaterial({color:0x39ff62,transparent:true,opacity:.98,depthTest:false});
const aimGlowMat=new THREE.MeshBasicMaterial({color:0x39ff62,transparent:true,opacity:.28,depthTest:false});
const aimLine=mesh(new THREE.CylinderGeometry(.055,.055,1,14),aimMat,0,0,0);aimLine.visible=false;aimLine.renderOrder=20;
const aimGlow=mesh(new THREE.CylinderGeometry(.12,.12,1,12),aimGlowMat,0,0,0);aimGlow.visible=false;aimGlow.renderOrder=19;
const aimArrow=mesh(new THREE.ConeGeometry(.17,.42,16),aimMat,0,0,0);aimArrow.visible=false;aimArrow.renderOrder=21;
function placeAim(dx,dy){const target=shotFromGesture(dx,dy),start=ball.position.clone(),end=new THREE.Vector3(target.x,target.y,gz),delta=end.clone().sub(start),length=delta.length(),direction=delta.clone().normalize(),mid=start.clone().add(end).multiplyScalar(.5);for(const obj of [aimLine,aimGlow]){obj.position.copy(mid);obj.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),direction);obj.scale.y=length;}aimArrow.position.copy(end).addScaledVector(direction,-.18);aimArrow.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),direction);aimLine.visible=aimGlow.visible=aimArrow.visible=true;}
function hideAim(){aimLine.visible=aimGlow.visible=aimArrow.visible=false;}
const state={shots:0,score:0,flight:null,drag:null,gameOver:false,saving:false,saved:false};
const list=$("top10");onSnapshot(query(collection(db,"gameScores",game,"entries"),orderBy("score","desc"),limit(10)),snap=>{list.replaceChildren();snap.docs.forEach((doc,i)=>{const d=doc.data(),li=document.createElement("li");for(const [cls,val] of [["rank",["🥇","🥈","🥉"][i]||String(i+1)],["player",d.name||"لاعب"],["points",d.score+" هدف من "+(d.shots||d.score)+" تسديدة"]]){const el=document.createElement(cls==="points"?"b":"span");el.className=cls;el.textContent=val;li.append(el)}list.append(li)})},console.warn);
function resize(){const w=$("game3d").clientWidth,h=$("game3d").clientHeight;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix()}new ResizeObserver(resize).observe($("game3d"));resize();
function update(){requestAnimationFrame(update);if(state.flight){const f=state.flight;if(f.phase==="ricochet"){const dt=.016;f.bounceTime+=dt;const previousZ=ball.position.z;f.bounceVelocity.y-=9.8*dt;ball.position.addScaledVector(f.bounceVelocity,dt);if(!f.goal&&previousZ>gz-ball.geometry.parameters.radius&&ball.position.z<=gz-ball.geometry.parameters.radius&&Math.abs(ball.position.x)<gw/2-ball.geometry.parameters.radius&&ball.position.y>ball.geometry.parameters.radius&&ball.position.y<gh-ball.geometry.parameters.radius){f.goal=true;state.score++;$("score").textContent=state.score;}ball.rotation.x+=f.spinX*1.8;ball.rotation.y+=f.spinY*1.8;ball.rotation.z+=f.spinZ*1.8;groundShadow.position.x=ball.position.x;groundShadow.position.z=ball.position.z;groundShadow.scale.setScalar(1.1);if(f.bounceTime>=.65){state.flight=null;land(f)}}else{f.t=Math.min(1,f.t+.023);const t=f.t,e=t*t*(3-2*t);
 // A little upward hop and forward commitment make the keeper feel alive during the dive.
 keeper.position.x=f.keeperTarget.x*e;keeper.position.y=f.keeperTarget.y*e+Math.sin(Math.PI*e)*.22;keeper.position.z=gz+.4+Math.sin(Math.PI*e)*.28;keeper.rotation.z=f.diveSign*Math.sin(Math.PI*e)*.82;keeper.rotation.x=-Math.sin(Math.PI*e)*.34;keeper.rotation.y=-Math.sin(Math.PI*e)*.12;
 keeperArmPivots.forEach((arm,i)=>{const side=i===0?-1:1;arm.rotation.z=side*(.12+Math.sin(Math.PI*e)*1.05);arm.rotation.x=-.18-Math.sin(Math.PI*e)*.72;});
 // Curved flight and continuous spin replace the perfectly straight ball movement.
 const curve=Math.sin(Math.PI*t)*f.curve;ball.position.set(f.from.x+(f.to.x-f.from.x)*t+curve,f.from.y+(f.to.y-f.from.y)*t+Math.sin(Math.PI*t)*f.arc,f.from.z+(f.to.z-f.from.z)*t);if(f.goal&&t>.72){const impact=(t-.72)/.28;goalNet.position.z=gz-1.2-Math.sin(Math.PI*impact)*.28;}ball.rotation.x+=f.spinX;ball.rotation.y+=f.spinY;ball.rotation.z+=f.spinZ;groundShadow.position.x=ball.position.x;groundShadow.position.z=ball.position.z;groundShadow.scale.setScalar(1-t*.6);if(!f.collisionChecked&&ball.position.z<=gz+ball.geometry.parameters.radius+.07){f.collisionChecked=true;const r=ball.geometry.parameters.radius+.07,postX=gw/2;let hitPost=false,hitBar=false;for(const px of [-postX,postX]){const nearestY=THREE.MathUtils.clamp(ball.position.y,0,gh);if(Math.hypot(ball.position.x-px,ball.position.y-nearestY)<=r)hitPost=true;}if(Math.abs(ball.position.y-gh)<=r&&Math.abs(ball.position.x)<=postX+r)hitBar=true;if(hitPost||hitBar){f.phase="ricochet";f.bounceTime=0;if(f.goal){state.score=Math.max(0,state.score-1);$("score").textContent=state.score;}f.goal=false;f.saved=false;const vx=(f.to.x-f.from.x)*1.38+f.curve*Math.PI*Math.cos(Math.PI*t)*1.38,vy=(f.to.y-f.from.y+f.arc*Math.PI*Math.cos(Math.PI*t))*1.38;let incoming=new THREE.Vector3(vx,vy,-(f.to.z-f.from.z)*1.38).normalize(),normal;if(hitPost){const px=Math.sign(ball.position.x||1)*postX;normal=new THREE.Vector3(ball.position.x-px,0,ball.position.z-gz).normalize();}else{normal=new THREE.Vector3(0,ball.position.y-gh,ball.position.z-gz).normalize();}if(normal.lengthSq()<.01)normal.set(hitPost?(Math.sign(ball.position.x)||1):0,hitBar?-1:0,.2);const reflected=incoming.clone().addScaledVector(normal,-2*incoming.dot(normal)).normalize();f.bounceVelocity=reflected.multiplyScalar(8.2);f.bounceVelocity.y+=hitBar?-1.2:.15;ball.position.z=gz+ball.geometry.parameters.radius+.08;if(hitPost)ball.position.x=Math.sign(ball.position.x||1)*(postX-r*.8);if(hitBar)ball.position.y=gh-r*.8;}}if(t===1&&f.phase!=="ricochet"){state.flight=null;land(f)}}}renderer.render(scene,camera)}update();
function land(f){
 state.shots++;
 $("score").textContent=state.score;
 $("attempts").textContent=state.shots;
 $("hint").textContent="المس الكرة واسحبها في اتجاه التسديد، ثم ارفع إصبعك.";
 if(f.goal){
  $("feedback").textContent="⚽ هدف! تسديدة رائعة!";
  $("feedback").className="feedback success";
  setTimeout(()=>{
   if(state.gameOver)return;
   ball.position.set(0,.23,5.15);
   groundShadow.position.set(0,-.045,5.15);
   groundShadow.scale.setScalar(1);
   keeper.position.set(0,0,gz+.4);
   keeper.rotation.set(0,0,0);
   keeperArmPivots.forEach(arm=>arm.rotation.set(0,0,0));
  },500);
  return;
 }
 // Every failed attempt ends the run: keeper save, rebound out, or a missed goal.
 state.gameOver=true;
 const reason=f.saved
  ?"🧤 أمسك الحارس الكرة! انتهت اللعبة."
  :f.postHit||f.crossbarHit
   ?"ارتطمت الكرة بالقائم أو العارضة وارتدت خارج المرمى! انتهت اللعبة."
   :"خارج المرمى! انتهت اللعبة.";
 $("feedback").textContent=reason;
 $("feedback").className="feedback miss";
 if(state.score>1){
  $("register").classList.remove("hidden");
  $("register").classList.add("is-open");
  $("playerName").value="";
  $("saveStatus").textContent="";
  $("save").disabled=false;
  $("playerName").focus({preventScroll:true});
 }else{
  $("register").classList.add("hidden");
  $("register").classList.remove("is-open");
  $("feedback").textContent+=" يلزم تسجيل هدفين على الأقل لإضافة اسمك إلى الترتيب.";
 }
}
function projectedBall(){const v=ball.position.clone().project(camera),r=renderer.domElement.getBoundingClientRect();return{x:r.left+(v.x+1)*r.width/2,y:r.top+(-v.y+1)*r.height/2}}
function shotFromGesture(dx,dy){const rect=renderer.domElement.getBoundingClientRect(),x=THREE.MathUtils.clamp(dx/rect.width*24,-13,13),y=THREE.MathUtils.clamp(.3+(-dy/rect.height)*9,.25,8.5),power=THREE.MathUtils.clamp(Math.hypot(dx,dy)/Math.min(rect.width,rect.height)*2.5,.35,1);return{x,y,power,curve:THREE.MathUtils.clamp(dx/rect.width*1.15,-.42,.42)}}
function updateAim(dx,dy){placeAim(dx,dy)}
function shoot(target){if(state.flight||state.gameOver)return;const x=target.x,y=target.y,p=target.power; // The ball must clear both posts and the crossbar; merely touching a post is not a goal.
 const ballRadius=.22,postRadius=.07,postX=gw/2,postHit=(Math.abs(Math.abs(x)-postX)<=ballRadius+postRadius&&y>=-ballRadius&&y<=gh+ballRadius),crossbarHit=(Math.abs(y-gh)<=ballRadius+postRadius&&Math.abs(x)<=postX+ballRadius),inside=Math.abs(x)<postX-ballRadius-postRadius&&y>ballRadius&&y<gh-ballRadius-postRadius&&!postHit&&!crossbarHit;// The goalkeeper guesses freely across the whole goal, independently of shot direction.
 const keeperTarget={x:THREE.MathUtils.randFloat(-4.25,4.25),y:THREE.MathUtils.randFloat(-.08,1.05)};// Count a save when the ball hits any part of the keeper: head, body, arms,
 // either leg, or the open space between the legs (not just the yellow jersey).
 function distanceToSegment(px,py,ax,ay,bx,by){
   const dx=bx-ax,dy=by-ay,len=dx*dx+dy*dy;
   const t=len?THREE.MathUtils.clamp(((px-ax)*dx+(py-ay)*dy)/len,0,1):0;
   return Math.hypot(px-(ax+t*dx),py-(ay+t*dy));
 }
 function hitsKeeper(px,py,target){
   const scale=1.12,rx=px-target.x,ry=py-target.y;
   const near=(cx,cy,r)=>Math.hypot(rx-cx*scale,ry-cy*scale)<=r*scale+.22;
   const segment=(ax,ay,bx,by,r)=>distanceToSegment(rx,ry,ax*scale,ay*scale,bx*scale,by*scale)<=r*scale+.22;
   const body=near(0,1.38,.39)||near(0,2.05,.22);
   const arms=segment(-.3,1.62,-.48,1.12,.105)||segment(.3,1.62,.48,1.12,.105);
   const legs=segment(-.17,1.05,-.2,.12,.13)||segment(.17,1.05,.2,.12,.13);
   // The keeper's legs form a narrow central blocking area as well.
   const betweenLegs=Math.abs(rx)<.18*scale+.22&&ry>=.08*scale-.22&&ry<=.95*scale+.22;
   return body||arms||legs||betweenLegs;
 }
 const keeperReach=hitsKeeper(x,y,keeperTarget);const saved=isPenalty&&inside&&keeperReach;const goal=inside&&!saved;if(goal)state.score++;$("shoot")?.setAttribute("disabled","disabled");$("feedback").textContent="الكرة في طريقها إلى المرمى...";$("feedback").className="feedback";hideAim();state.flight={t:0,from:ball.position.clone(),to:new THREE.Vector3(x,Math.max(.22,y),gz),arc:.82+p*1.15,curve:target.curve||0,spinX:.11+p*.08,spinY:.16+p*.1,spinZ:.035,goal,saved,postHit:postHit&&!saved,crossbarHit:crossbarHit&&!saved,keeperTarget,diveSign:keeperTarget.x>=0?-1:1};}
const canvas=renderer.domElement;
canvas.addEventListener("pointerdown",e=>{if(state.gameOver||state.flight||state.drag)return;const p=projectedBall();if(Math.hypot(e.clientX-p.x,e.clientY-p.y)>95)return;e.preventDefault();canvas.setPointerCapture(e.pointerId);state.drag={id:e.pointerId,x:e.clientX,y:e.clientY};$("feedback").textContent="اسحب إصبعك نحو المكان الذي تريد التسديد إليه...";$("feedback").className="feedback";});
canvas.addEventListener("pointermove",e=>{if(!state.drag||state.drag.id!==e.pointerId)return;const dx=e.clientX-state.drag.x,dy=e.clientY-state.drag.y;updateAim(dx,dy)});
canvas.addEventListener("pointerup",e=>{if(!state.drag||state.drag.id!==e.pointerId)return;const dx=e.clientX-state.drag.x,dy=e.clientY-state.drag.y;state.drag=null;hideAim();if(Math.hypot(dx,dy)<18){$("feedback").textContent="اسحب الكرة بإصبعك لتسديدها.";return}shoot(shotFromGesture(dx,dy))});
canvas.addEventListener("pointercancel",()=>{state.drag=null;hideAim()});
$("playAgainFromRegister")?.addEventListener("click",()=>$("restart").click());
$("restart").addEventListener("click",()=>{state.shots=0;state.score=0;state.flight=null;state.drag=null;state.gameOver=false;state.saving=false;state.saved=false;ball.position.set(0,.23,5.15);groundShadow.position.set(0,-.045,5.15);keeper.position.set(0,0,gz+.4);keeper.rotation.set(0,0,0);keeperArmPivots.forEach(arm=>arm.rotation.set(0,0,0));$("score").textContent="0";$("attempts").textContent="0";$("register").classList.add("hidden");$("register").classList.remove("is-open");$("playerName").value="";$("saveStatus").textContent="";$("save").disabled=false;$("feedback").textContent="المس الكرة واسحب للتسديد!";$("hint").textContent="اسحب من الكرة إلى اليمين أو اليسار أو الأعلى أو الأسفل، ثم ارفع إصبعك."});
$("save").addEventListener("click",async()=>{if(state.saving||state.saved)return;const name=$("playerName").value.trim().replace(/\s+/g," ");if(name.length<2||name.length>24){$("saveStatus").textContent="اكتب اسماً صحيحاً من حرفين إلى 24 حرفاً.";return}state.saving=true;$("save").disabled=true;try{await addDoc(collection(db,"gameScores",game,"entries"),{name,score:state.score,shots:state.shots,createdAt:serverTimestamp()});state.saved=true;$("saveStatus").textContent="تم تسجيل نتيجتك في أفضل 10! اضغط «إعادة اللعب» للمحاولة مجدداً.";$("save").textContent="تم حفظ النتيجة";setTimeout(()=>{$("register").classList.add("hidden");$("register").classList.remove("is-open")},1800);}catch(e){$("saveStatus").textContent="تعذر الحفظ. تحقق من الاتصال وحاول مجدداً.";$("save").disabled=false;}finally{state.saving=false}});
