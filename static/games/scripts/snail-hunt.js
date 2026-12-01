// snail-hunt.js — 贴敌放雷
// 核心逻辑：
//   1. 找最近的敌人（距离 ≤ 3）
//   2. 走一步靠近
//   3. 距离 ≤ 1 时放雷，然后跑
//   4. 没敌人够近 → 游走攒位置

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];
  var bombCd = 0;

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

  function findFlee(st, c, r) {
    var mine = blastSet(st, c, r);
    var best = null, bestD = -1;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      var nc = c + DELTA[d][0], nr = r + DELTA[d][1];
      if (!mine[nc+','+nr] && canWalk(st, d)) {
        var dist = Math.abs(nc-c) + Math.abs(nr-r);
        if (dist > bestD) { bestD = dist; best = d; }
      }
    }
    return best;
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    var enemies = st.enemies || [];
    if (enemies.length === 0) return null;

    // 找最近的敌人
    var tgt = null, td = 999;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
      if (d < td) { td = d; tgt = e; }
    }
    if (!tgt) return null;

    // 距离 0：我就在敌人旁边（不应该，碰到就死了）
    // 距离 1：放雷！
    if (td === 1 && bombCd === 0) {
      var flee = findFlee(st, st.col, st.row);
      if (flee) {
        bombCd = 5;
        return { dir: flee, bomb: true };
      }
      // 没退路 → 先跑
      var run = null;
      for (var r = 0; r < 4; r++) {
        if (canWalk(st, DIRS[r])) { run = DIRS[r]; break; }
      }
      return run ? { dir: run } : null;
    }

    // 距离 2-3：靠近一步
    if (td <= 3) {
      var dc = tgt.col - st.col, dr = tgt.row - st.row;
      var pref = (Math.abs(dc) >= Math.abs(dr)) ? (dc > 0 ? 'right' : 'left') : (dr > 0 ? 'down' : 'up');
      if (canWalk(st, pref)) return { dir: pref };
      var alt = (pref === 'right' || pref === 'left') ? (dr > 0 ? 'down' : 'up') : (dc > 0 ? 'right' : 'left');
      if (canWalk(st, alt)) return { dir: alt };
      // 走不了就随便走
      for (var w = 0; w < 4; w++) {
        if (canWalk(st, DIRS[w])) return { dir: DIRS[w] };
      }
    }

    // 距离 > 3：游走
    for (var w2 = 0; w2 < 4; w2++) {
      if (canWalk(st, DIRS[w2])) return { dir: DIRS[w2] };
    }
    return { dir: 'right' };
  };

  window.__bmStats = function() { return { mode: 'hunt', cd: bombCd }; };
})();
