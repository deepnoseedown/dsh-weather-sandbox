// snail-v2.js — 修横跳 + 修退路判断
// 改动：
//   1. 横跳检测：同对格子来回 2 次 → 强制垂直方向
//   2. findFlee 放宽：只要有一个邻居不在爆区就行
//   3. 兜底：锁定方向走 3 拍，不来回算

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];
  var OPP = { up:'down', down:'up', left:'right', right:'left' };

  var lockDir = null;
  var lockCount = 0;
  var bombCd = 0;
  var lastPos = null;
  var lastDir = null;
  var bounceCount = 0;
  var bouncePair = null;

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

  // 找退路：不在"我的爆炸范围"里的可走邻居
  function findFlee(st, c, r) {
    var mine = blastSet(st, c, r);
    var best = null, bestD = -1;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      var nc = c + DELTA[d][0], nr = r + DELTA[d][1];
      var key = nc+','+nr;
      if (!mine[key] && canWalk(st, d)) {
        var dist = Math.abs(nc-c) + Math.abs(nr-r);
        if (dist > bestD) { bestD = dist; best = d; }
      }
    }
    return best;
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    var ds = dangerSet(st);

    // ===== 横跳检测 =====
    if (lastPos && lastDir) {
      var prev = lastPos;
      var now = me;
      var pair = [prev, now].sort().join('|');
      if (pair === bouncePair) {
        bounceCount++;
        if (bounceCount >= 2) {
          // 强制垂直方向
          var perp = (lastDir === 'left' || lastDir === 'right') ? 
            (st.canGo && st.canGo.indexOf('up') !== -1 ? 'up' : 'down') :
            (st.canGo && st.canGo.indexOf('left') !== -1 ? 'left' : 'right');
          if (canWalk(st, perp)) {
            lockDir = perp; lockCount = 0; bounceCount = 0; bouncePair = null;
            lastPos = me; lastDir = perp;
            return { dir: perp };
          }
          // 垂直也走不了，试另一个
          var perp2 = (perp === 'up') ? 'down' : 'up';
          if (canWalk(st, perp2)) {
            lockDir = perp2; lockCount = 0; bounceCount = 0; bouncePair = null;
            lastPos = me; lastDir = perp2;
            return { dir: perp2 };
          }
        }
      } else {
        bouncePair = pair;
        bounceCount = 1;
      }
    }

    // ---- P0: 我在爆炸范围内 → 逃 ----
    if (ds[me] || st.inDanger) {
      var safe = null;
      for (var i = 0; i < 4; i++) {
        var d = DIRS[i];
        var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
        if (canWalk(st, d) && !ds[nc+','+nr]) { safe = d; break; }
      }
      if (safe) {
        lockDir = safe; lockCount = 0;
        lastPos = me; lastDir = safe;
        return { dir: safe };
      }
      for (var j = 0; j < 4; j++) {
        if (canWalk(st, DIRS[j])) {
          lockDir = DIRS[j]; lockCount = 0;
          lastPos = me; lastDir = DIRS[j];
          return { dir: DIRS[j] };
        }
      }
      return { dir: 'down' };
    }

    // ---- P1: 场上有雷 → 远离 ----
    if ((st.bombs||[]).length > 0) {
      var away = null;
      for (var a = 0; a < 4; a++) {
        var da = DIRS[a];
        var na = st.col + DELTA[da][0], nra = st.row + DELTA[da][1];
        if (canWalk(st, da) && !ds[na+','+nra]) { away = da; break; }
      }
      if (away) {
        lockDir = away; lockCount = 0;
        lastPos = me; lastDir = away;
        return { dir: away };
      }
      return null;
    }

    // ---- P2: 吃道具 ----
    var pk = null, pkd = 999;
    if (st.powerUp && typeof st.powerUp.col === 'number') {
      var pd = Math.abs(st.powerUp.col - st.col) + Math.abs(st.powerUp.row - st.row);
      if (pd > 0 && pd < 8) { pk = st.powerUp; pkd = pd; }
    }
    if (st.grid) {
      for (var gy = 0; gy < st.grid.length; gy++) {
        for (var gx = 0; gx < st.grid[gy].length; gx++) {
          if (st.grid[gy][gx] === '+') {
            var cc = st.col - 4 + gx, rr = st.row - 4 + gy;
            if (cc === st.col && rr === st.row) continue;
            var d2 = Math.abs(cc - st.col) + Math.abs(rr - st.row);
            if (d2 < pkd) { pk = {col:cc, row:rr}; pkd = d2; }
          }
        }
      }
    }
    if (pk) {
      // 贪心走向道具
      var dc = pk.col - st.col, dr = pk.row - st.row;
      var pref = (Math.abs(dc) > Math.abs(dr)) ? (dc > 0 ? 'right' : 'left') : (dr > 0 ? 'down' : 'up');
      if (canWalk(st, pref)) {
        lockDir = pref; lockCount = 0;
        lastPos = me; lastDir = pref;
        return { dir: pref };
      }
      var alt = (pref === 'right' || pref === 'left') ? (dr > 0 ? 'down' : 'up') : (dc > 0 ? 'right' : 'left');
      if (canWalk(st, alt)) {
        lockDir = alt; lockCount = 0;
        lastPos = me; lastDir = alt;
        return { dir: alt };
      }
    }

    // ---- P3: 贴敌放雷 ----
    var enemies = st.enemies || [];
    if (bombCd === 0) {
      for (var ei = 0; ei < enemies.length; ei++) {
        var e = enemies[ei];
        var ed = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
        if (ed <= 2) {
          var flee = findFlee(st, st.col, st.row);
          if (flee) {
            bombCd = 5;
            lockDir = flee; lockCount = 0;
            lastPos = me; lastDir = flee;
            return { dir: flee, bomb: true };
          }
        }
      }
    }

    // ---- P4: 身边有砖 → 放雷 ----
    if (bombCd === 0 && st.around) {
      var hasBrick = false;
      for (var b = 0; b < 4; b++) {
        if (st.around[DIRS[b]] === '砖') { hasBrick = true; break; }
      }
      if (hasBrick) {
        var flee2 = findFlee(st, st.col, st.row);
        if (flee2) {
          bombCd = 5;
          lockDir = flee2; lockCount = 0;
          lastPos = me; lastDir = flee2;
          return { dir: flee2, bomb: true };
        }
      }
    }

    // ---- P5: 追敌 ----
    if (enemies.length > 0) {
      var tgt = null, td = 999;
      for (var ti = 0; ti < enemies.length; ti++) {
        var e2 = enemies[ti];
        var d3 = Math.abs(e2.col - st.col) + Math.abs(e2.row - st.row);
        if (d3 < td) { td = d3; tgt = e2; }
      }
      if (tgt && td > 0 && td < 8) {
        var dc2 = tgt.col - st.col, dr2 = tgt.row - st.row;
        var pref2 = (Math.abs(dc2) > Math.abs(dr2)) ? (dc2 > 0 ? 'right' : 'left') : (dr2 > 0 ? 'down' : 'up');
        if (canWalk(st, pref2)) {
          lockDir = pref2; lockCount = 0;
          lastPos = me; lastDir = pref2;
          return { dir: pref2 };
        }
        var alt2 = (pref2 === 'right' || pref2 === 'left') ? (dr2 > 0 ? 'down' : 'up') : (dc2 > 0 ? 'right' : 'left');
        if (canWalk(st, alt2)) {
          lockDir = alt2; lockCount = 0;
          lastPos = me; lastDir = alt2;
          return { dir: alt2 };
        }
      }
    }

    // ---- P6: 兜底——锁方向走 ----
    if (lockDir && lockCount < 3 && canWalk(st, lockDir)) {
      lockCount++;
      lastPos = me; lastDir = lockDir;
      return { dir: lockDir };
    }

    for (var f = 0; f < 4; f++) {
      var df = DIRS[f];
      if (canWalk(st, df)) {
        lockDir = df; lockCount = 0;
        lastPos = me; lastDir = df;
        return { dir: df };
      }
    }
    return { dir: 'down' };
  };

  window.__bmStats = function() { return { version: 'snail-v2' }; };
})();
