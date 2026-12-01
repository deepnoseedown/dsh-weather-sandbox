// snail-dispatcher-v3.js — 加"卡圈检测"
// 如果 5 拍内同一个格子被访问 2 次以上 → 强制走没去过的方向

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];
  var OPP = { up:'down', down:'up', left:'right', right:'left' };

  var mode = 'WANDER';
  var bombCd = 0;
  var recent = [];       // 最近 5 个位置
  var lastBombCell = null;
  var lastDir = null;
  var reversalCount = 0;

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
    (st.enemies||[]).forEach(function(e){ a[e.col+','+e.row] = 1; });
    return a;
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

  function switchMode(st) {
    var me = st.col + ',' + st.row;
    var ds = dangerSet(st);
    if (ds[me] || st.inDanger || (st.bombs||[]).length > 0) { mode = 'FLEE'; return; }
    var minDist = 999;
    (st.enemies||[]).forEach(function(e){
      var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
      if (d < minDist) minDist = d;
    });
    if (minDist <= 3) { mode = 'HUNT'; return; }
    if (st.around) {
      var hasBrick = false;
      for (var i = 0; i < 4; i++) { if (st.around[DIRS[i]] === '砖') { hasBrick = true; break; } }
      if (hasBrick && bombCd === 0) {
        var flee = findFlee(st, st.col, st.row);
        if (flee) { mode = 'BRICK'; return; }
      }
    }
    mode = 'WANDER';
  }

  // 卡圈检测：最近 5 拍里有没有重复格子
  function isStuck(st) {
    var me = st.col + ',' + st.row;
    var count = 0;
    for (var i = 0; i < recent.length; i++) {
      if (recent[i] === me) count++;
    }
    return count >= 2;
  }

  // 强制走没去过的方向
  function escapeStuck(st) {
    var me = st.col + ',' + st.row;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      if (!canWalk(st, d)) continue;
      var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
      var key = nc+','+nr;
      var visited = false;
      for (var j = 0; j < recent.length; j++) {
        if (recent[j] === key) { visited = true; break; }
      }
      if (!visited) return d;
    }
    // 全去过 → 随便一个
    for (var k = 0; k < 4; k++) {
      if (canWalk(st, DIRS[k])) return DIRS[k];
    }
    return 'down';
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;
    var me = st.col + ',' + st.row;

    // 记录位置
    recent.push(me);
    if (recent.length > 5) recent.shift();

    // 卡圈 → 强制逃生
    if (isStuck(st)) {
      var esc = escapeStuck(st);
      lastDir = esc;
      recent = [];  // 重置
      return { dir: esc };
    }

    switchMode(st);
    var result;

    if (mode === 'FLEE') {
      var ds = dangerSet(st);
      var safe = null;
      for (var i = 0; i < 4; i++) {
        var d = DIRS[i];
        var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
        if (canWalk(st, d) && !ds[nc+','+nr]) { safe = d; break; }
      }
      if (safe) result = { dir: safe };
      else { for (var j = 0; j < 4; j++) { if (canWalk(st, DIRS[j])) { result = { dir: DIRS[j] }; break; } } }
      if (!result) result = { dir: 'down' };

    } else if (mode === 'HUNT') {
      var tgt = null, td = 999;
      (st.enemies||[]).forEach(function(e){
        var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
        if (d < td) { td = d; tgt = e; }
      });
      if (td === 1 && bombCd === 0) {
        var flee = findFlee(st, st.col, st.row);
        if (flee) { bombCd = 5; lastBombCell = me; result = { dir: flee, bomb: true }; }
      }
      if (!result && tgt && td <= 3) {
        var dc = tgt.col - st.col, dr = tgt.row - st.row;
        var pref = (Math.abs(dc) >= Math.abs(dr)) ? (dc > 0 ? 'right' : 'left') : (dr > 0 ? 'down' : 'up');
        if (canWalk(st, pref)) result = { dir: pref };
        else {
          var alt = (pref === 'right' || pref === 'left') ? (dr > 0 ? 'down' : 'up') : (dc > 0 ? 'right' : 'left');
          if (canWalk(st, alt)) result = { dir: alt };
          else { for (var w = 0; w < 4; w++) { if (canWalk(st, DIRS[w])) { result = { dir: DIRS[w] }; break; } } }
        }
      }
      if (!result) result = { dir: 'right' };

    } else if (mode === 'BRICK') {
      if (bombCd === 0 && me !== lastBombCell) {
        var flee2 = findFlee(st, st.col, st.row);
        if (flee2) { bombCd = 5; lastBombCell = me; result = { dir: flee2, bomb: true }; }
      }
      if (!result) { for (var w2 = 0; w2 < 4; w2++) { if (canWalk(st, DIRS[w2])) { result = { dir: DIRS[w2] }; break; } } }
      if (!result) result = { dir: 'right' };

    } else {
      var ds2 = dangerSet(st);
      var es = enemySet(st);
      var best = null, bestScore = -999;
      for (var i2 = 0; i2 < 4; i2++) {
        var d2 = DIRS[i2];
        if (!canWalk(st, d2)) continue;
        var nc2 = st.col + DELTA[d2][0], nr2 = st.row + DELTA[d2][1];
        var key = nc2+','+nr2;
        var score = 0;
        if (!ds2[key]) score += 10;
        if (!es[key]) score += 5;
        // 惩罚最近走过的
        for (var r = 0; r < recent.length; r++) {
          if (recent[r] === key) score -= 20;
        }
        (st.enemies||[]).forEach(function(e){ score += Math.abs(e.col - nc2) + Math.abs(e.row - nr2); });
        if (score > bestScore) { bestScore = score; best = d2; }
      }
      if (best) result = { dir: best };
      else { for (var j2 = 0; j2 < 4; j2++) { if (canWalk(st, DIRS[j2])) { result = { dir: DIRS[j2] }; break; } } }
      if (!result) result = { dir: 'down' };
    }

    lastDir = result.dir;
    return result;
  };

  window.__bmStats = function() {
    return { mode: mode, cd: bombCd, recent: recent.join(',') };
  };
})();
