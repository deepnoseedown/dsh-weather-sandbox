// snail-flee.js — 纯逃命
// 只做一件事：往不在爆炸范围、没有敌人、能走的方向走。
// 不思考、不放雷、不追敌。就是活着。

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];

  function canWalk(st, dir) {
    return st.canGo && st.canGo.indexOf(dir) !== -1;
  }

  function blastSet(st, c, r) {
    var p = (typeof st.fire === 'number' && st.fire > 0) ? st.fire : 1;
    var s = {}; s[c+','+r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        s[(c+d[0]*k)+','+(r+d[1]*k)] = 1;
      }
    }
    return s;
  }

  function dangerSet(st) {
    var a = {};
    (st.bombs||[]).forEach(function(b){
      var bl = blastSet(st, b.col, b.row);
      for (var k in bl) a[k] = 1;
    });
    return a;
  }

  // 敌人所在格
  function enemySet(st) {
    var a = {};
    (st.enemies||[]).forEach(function(e){
      a[e.col+','+e.row] = 1;
    });
    return a;
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    var me = st.col + ',' + st.row;
    var ds = dangerSet(st);
    var es = enemySet(st);

    // 评分：安全 > 离敌人远 > 随便走
    var best = null, bestScore = -999;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      if (!canWalk(st, d)) continue;
      var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
      var key = nc+','+nr;
      var score = 0;
      if (!ds[key]) score += 10;  // 不在爆炸范围
      if (!es[key]) score += 5;   // 没有敌人
      // 离当前危险格越远越好
      score += Math.abs(nc - st.col) + Math.abs(nr - st.row);
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (best) return { dir: best };

    // 全堵 → 随便一个能走的
    for (var j = 0; j < 4; j++) {
      if (canWalk(st, DIRS[j])) return { dir: DIRS[j] };
    }
    return { dir: 'down' };
  };

  window.__bmStats = function() { return { mode: 'flee' }; };
})();
