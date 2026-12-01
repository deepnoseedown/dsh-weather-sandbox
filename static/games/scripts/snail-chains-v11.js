// v11: 简单横跳检测
(function(){
function B(){return window.BM}function S(){return window.SKILLS}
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
window.__bomberDecide=function(st){
if(!st)return null;
var em=S().flee(st);
if(em){last=st.col+','+st.row;ld=em.dir;return em}
if((st.bombs||[]).length>0){var wt=S().waitBomb(st);if(wt){last=st.col+','+st.row;ld=wt.dir;return wt}}
var a=S().wander(st)||{dir:'down'};
a.dir=bounce(st,a.dir);
last=st.col+','+st.row;ld=a.dir;
return a;
};
window.__bmStats=function(){return{bounce:count,pair:pair}};
})();
