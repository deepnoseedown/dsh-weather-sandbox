// snail-wander.js — 安全游走
// 目的：攒位置、避敌人、等机会。
// 逻辑：走最安全的路（不在爆区、没敌人、离危险远）。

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

  function enemySet(st) {
    var a = {};
    (st.enemies||[]).forEach(function(e){
      a[e.col+','+e.row] = 1;
    });
    return a;
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    var ds = dangerSet(st);
    var es = enemySet(st);

    var best = null, bestScore = -999;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      if (!canWalk(st, d)) continue;
      var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
      var key = nc+','+nr;
      var score = 0;
      if (!ds[key]) score += 10;
      if (!es[key]) score += 5;
      // 离敌人越远越好
      (st.enemies||[]).forEach(function(e){
        score += Math.abs(e.col - nc) + Math.abs(e.row - nr);
      });
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (best) return { dir: best };
    for (var j = 0; j < 4; j++) {
      if (canWalk(st, DIRS[j])) return { dir: DIRS[j] };
    }
    return { dir: 'down' };
  };

  window.__bmStats = function() { return { mode: 'wander' }; };
})();
