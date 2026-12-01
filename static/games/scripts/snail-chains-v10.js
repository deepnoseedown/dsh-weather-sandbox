// v10: 黑名单 + 智能放雷
(function(){
function B(){return window.BM}function S(){return window.SKILLS}
var chain=null,lock=0,cd=0,lb=null,lp=null,ld=null,bp=null,bc=0,bl={};
function db(st,d){var m=st.col+','+st.row;if(lp&&ld){var p=[lp,m].sort().join('|');if(p===bp){bc++;if(bc>=2){var pp;if(ld==='l'||ld==='r'){pp=(st.canGo&&st.canGo.indexOf('up')!==-1)?'up':'down'}else{pp=(st.canGo&&st.canGo.indexOf('left')!==-1)?'left':'right'}bc=0;bp=null;return pp}}else{bp=p;bc=1}}else{bp=null;bc=0}return d}
function ss(n){return function(st){var s=S()[n];if(!s)return null;return s(st)}}
function fb(st){var ds=['right','down','left','up'];for(var i=0;i<4;i++){if(st.canGo&&st.canGo.indexOf(ds[i])!==-1)return{dir:ds[i]}}return{dir:'down'}}
function cF(){return{name:'FLEE',steps:[ss('flee'),ss('flee'),ss('wander')]}}
function cW(){return{name:'WAIT',steps:[ss('waitBomb'),ss('waitBomb'),ss('wander')]}}
function cH(st){var e=B().findEnemies(st);if(!e.length)return null;var stp=[];for(var i=0;i<3;i++){stp.push(function(s){var e2=B().findEnemies(s);if(!e2.length)return null;var d=B().pathStep(s,e2[0].col,e2[0].row);return d?{dir:d}:null})}stp.push(function(s){var e2=B().findEnemies(s);if(!e2.length)return null;var cl=e2.filter(function(x){return Math.abs(x.col-s.col)+Math.abs(x.row-s.row)<=2});if(!cl.length)return null;if(cd>0||s.col+','+s.row===lb)return null;var d=B().escapeDir(s,s.col,s.row);if(!d)return null;cd=5;lb=s.col+','+s.row;return{dir:d,bomb:true}});stp.push(ss('wander'));return{name:'HUNT',steps:stp}}
function cB(){return{name:'BRICK',steps:[ss('goToBrick'),ss('breakHere'),ss('wander')]}}
function cP(){return{name:'PICKUP',steps:[ss('pickup'),ss('pickup'),ss('wander')]}}
function cD(){return{name:'DOOR',steps:[ss('door'),ss('door'),ss('wander')]}}
function cWan(){return{name:'WANDER',steps:[ss('wander'),ss('wander'),ss('wander')]}}
function isBl(n){return bl[n]&&bl[n]>0}
function blAdd(n){bl[n]=3}
function tickBl(){for(var k in bl){if(bl[k]>0)bl[k]--}}
function pick(st){var B2=B();if(st.door&&st.door.revealed&&!isBl('DOOR'))return cD();var pk=B2.findPickups(st);if(pk.length){var np=pk.filter(function(p){return Math.abs(p.col-st.col)+Math.abs(p.row-st.row)<=3});if(np.length&&!isBl('PICKUP'))return cP()}var en=B2.findEnemies(st)||[];var ne=en.filter(function(e){return Math.abs(e.col-st.col)+Math.abs(e.row-st.row)<=4});if(ne.length){var c=cH(st);if(c&&!isBl('HUNT'))return c}var br=B2.findBricks(st);if(br.length){if(B2.escapeDir(st,st.col,st.row)&&!isBl('BRICK'))return cB()}if(pk.length&&!isBl('PICKUP'))return cP();return cWan()}
window.__bomberDecide=function(st){if(!st)return null;if(cd>0)cd--;if(lock>0)lock--;tickBl();var em=S().flee(st);if(em){chain=null;lock=0;lp=st.col+','+st.row;ld=em.dir;return em}if((st.bombs||[]).length>0){var wt=S().waitBomb(st);if(wt){chain=null;lock=0;lp=st.col+','+st.row;ld=wt.dir;return wt}}if(chain&&lock>0&&chain.idx<chain.steps.length){var a=chain.steps[chain.idx](st);chain.idx++;if(a){a.dir=db(st,a.dir);lp=st.col+','+st.row;ld=a.dir;return a}if(chain.idx<chain.steps.length){var nx=chain.steps[chain.idx](st);chain.idx++;if(nx){nx.dir=db(st,nx.dir);lp=st.col+','+st.row;ld=nx.dir;return nx}}chain=null;lock=0;blAdd(chain.name)}if(!chain||chain.idx>=chain.steps.length){var pk=pick(st);if(!pk||!pk.steps.length)return fb(st);chain={steps:pk.steps,idx:0,name:pk.name};lock=8;lp=null;ld=null;bp=null;bc=0}var ac=chain.steps[chain.idx](st);chain.idx++;if(!ac){var w=S().wander(st);if(w){chain=null;lock=0;w.dir=db(st,w.dir);lp=st.col+','+st.row;ld=w.dir;return w}chain=null;lock=0;var f=fb(st);lp=st.col+','+st.row;ld=f.dir;return f}lp=st.col+','+st.row;ld=ac.dir;return ac};
window.__bmStats=function(){return{chain:chain?(chain.name+' '+chain.idx+'/'+chain.steps.length):'none',lock:lock,cd:cd,bl:bl}};
})();
