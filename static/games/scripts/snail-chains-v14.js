// v14: 敌人靠近强制逃跑
(function(){
function B(){return window.BM}function S(){return window.SKILLS}
var chain=null,lock=0,cd=0,lb=null;
var last=null,ld=null,pair=null,count=0;
function bounce(st,dir){
var me=st.col+','+st.row;
if(last&&ld){
var p=[last,me].sort().join('|');
if(p===pair){count++;if(count>=2){
var perp;
if(ld==='left'||ld==='right'){perp=(st.canGo&&st.canGo.indexOf('up')!==-1)?'up':'down'}
else{perp=(st.canGo&&st.canGo.indexOf('left')!==-1)?'left':'right'}
count=0;pair=null;return perp;
}}else{pair=p;count=1}
}else{pair=null;count=0}
return dir;
}
function ss(n){return function(st){var s=S()[n];if(!s)return null;return s(st)}}
function fb(st){var ds=['right','down','left','up'];for(var i=0;i<4;i++){if(st.canGo&&st.canGo.indexOf(ds[i])!==-1)return{dir:ds[i]}}return{dir:'down'}}
function cF(){return{name:'FLEE',steps:[ss('flee'),ss('flee'),ss('wander')]}}
function cW(){return{name:'WAIT',steps:[ss('waitBomb'),ss('waitBomb'),ss('wander')]}}
function cH(st){var e=B().findEnemies(st);if(!e.length)return null;var stp=[];for(var i=0;i<3;i++){stp.push(function(s){var e2=B().findEnemies(s);if(!e2.length)return null;var d=B().pathStep(s,e2[0].col,e2[0].row);return d?{dir:d}:null})}stp.push(function(s){var e2=B().findEnemies(s);if(!e2.length)return null;var cl=e2.filter(function(x){return Math.abs(x.col-s.col)+Math.abs(x.row-s.row)<=2});if(!cl.length)return null;if(cd>0||s.col+','+s.row===lb)return null;var d=B().escapeDir(s,s.col,s.row);if(!d)return null;cd=5;lb=s.col+','+s.row;return{dir:d,bomb:true}});stp.push(ss('wander'));return{name:'HUNT',steps:stp}}
function cB(){return{name:'BRICK',steps:[ss('goToBrick'),ss('breakHere'),ss('wander')]}}
function cP(){return{name:'PICKUP',steps:[ss('pickup'),ss('pickup'),ss('wander')]}}
function cD(){return{name:'DOOR',steps:[ss('door'),ss('door'),ss('wander')]}}
function cWan(){return{name:'WANDER',steps:[ss('wander'),ss('wander'),ss('wander')]}}
var bl={};
function isBl(n){return bl[n]&&bl[n]>0}
function blAdd(n){bl[n]=3}
function tickBl(){for(var k in bl){if(bl[k]>0)bl[k]--}}
function pick(st){var B2=B();if(st.door&&st.door.revealed&&!isBl('DOOR'))return cD();var pk=B2.findPickups(st);if(pk.length){var np=pk.filter(function(p){return Math.abs(p.col-st.col)+Math.abs(p.row-st.row)<=3});if(np.length&&!isBl('PICKUP'))return cP()}var en=B2.findEnemies(st)||[];var ne=en.filter(function(e){return Math.abs(e.col-st.col)+Math.abs(e.row-st.row)<=4});if(ne.length){var c=cH(st);if(c&&!isBl('HUNT'))return c}var br=B2.findBricks(st);if(br.length){if(B2.escapeDir(st,st.col,st.row)&&!isBl('BRICK'))return cB()}if(pk.length&&!isBl('PICKUP'))return cP();return cWan()}
function enemyNear(st){var en=B().findEnemies(st)||[];return en.some(function(e){return Math.abs(e.col-st.col)+Math.abs(e.row-st.row)<=2})}
window.__bomberDecide=function(st){
if(!st)return null;
if(cd>0)cd--;if(lock>0)lock--;tickBl();
// 敌人靠近 ≤ 2 → 强制逃跑
if(enemyNear(st)){
var em=S().flee(st)||{dir:'down'};
chain=null;lock=0;
em.dir=bounce(st,em.dir);
last=st.col+','+st.row;ld=em.dir;
return em;
}
var em2=S().flee(st);
if(em2){chain=null;lock=0;last=st.col+','+st.row;ld=em2.dir;return em2}
if((st.bombs||[]).length>0){var wt=S().waitBomb(st);if(wt){chain=null;lock=0;last=st.col+','+st.row;ld=wt.dir;return wt}}
if(chain&&lock>0&&chain.idx<chain.steps.length){var a=chain.steps[chain.idx](st);chain.idx++;if(a){a.dir=bounce(st,a.dir);last=st.col+','+st.row;ld=a.dir;return a}if(chain.idx<chain.steps.length){var nx=chain.steps[chain.idx](st);chain.idx++;if(nx){nx.dir=bounce(st,nx.dir);last=st.col+','+st.row;ld=nx.dir;return nx}}chain=null;lock=0;blAdd(chain.name)}
if(!chain||chain.idx>=chain.steps.length){var pk=pick(st);if(!pk||!pk.steps.length){var f=fb(st);f.dir=bounce(st,f.dir);last=st.col+','+st.row;ld=f.dir;return f}chain={steps:pk.steps,idx:0,name:pk.name};lock=8}
var ac=chain.steps[chain.idx](st);chain.idx++;
if(!ac){var w=S().wander(st);if(w){chain=null;lock=0;w.dir=bounce(st,w.dir);last=st.col+','+st.row;ld=w.dir;return w}chain=null;lock=0;var f2=fb(st);f2.dir=bounce(st,f2.dir);last=st.col+','+st.row;ld=f2.dir;return f2}
ac.dir=bounce(st,ac.dir);last=st.col+','+st.row;ld=ac.dir;return ac;
};
window.__bmStats=function(){return{chain:chain?(chain.name+' '+chain.idx+'/'+chain.steps.length):'none',lock:lock,cd:cd,bl:bl,bounce:count,enemyNear:enemyNear?true:false}};
})();
