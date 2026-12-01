// snail-chains-v2.js — 修递归死循环
// 链执行不了 → 直接返回兜底动作，不递归

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];

  var currentChain = null;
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

  function dangerSet(st) {
    var a = {};
    (st.bombs||[]).forEach(function(b){
      var bl = blastSet(st, b.col, b.row);
      for (var k in bl) a[k] = 1;
    });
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

  function atomWalk(st, dir) {
    return canWalk(st, dir) ? { dir: dir } : null;
  }

  function atomBombAndRun(st) {
    var flee = findFlee(st, st.col, st.row);
    if (flee && bombCd === 0) { bombCd = 5; return { dir: flee, bomb: true }; }
    return null;
  }

  // ===== 链 =====
  function chainFlee(st) {
    var ds = dangerSet(st);
    var safe = null;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
      if (canWalk(st, d) && !ds[nc+','+nr]) { safe = d; break; }
    }
    if (!safe) { for (var j = 0; j < 4; j++) { if (canWalk(st, DIRS[j])) { safe = DIRS[j]; break; } } }
    if (!safe) safe = 'down';
    return [
      { dir: safe },
      { dir: safe },
      { dir: (safe === 'up' || safe === 'down') ? 'right' : 'down' }
    ];
  }

  function chainHunt(st) {
    var tgt = null, td = 999;
    (st.enemies||[]).forEach(function(e){
      var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
      if (d < td) { td = d; tgt = e; }
    });
    if (!tgt || td > 4) return null;

    var steps = [];
    var approach = Math.min(td - 1, 2);
    for (var i = 0; i < approach; i++) {
      (function(t){
        steps.push(function(s) {
          var dc = t.col - s.col, dr = t.row - s.row;
          var pref = (Math.abs(dc) >= Math.abs(dr)) ? (dc > 0 ? 'right' : 'left') : (dr > 0 ? 'down' : 'up');
          if (canWalk(s, pref)) return { dir: pref };
          var alt = (pref === 'right' || pref === 'left') ? (dr > 0 ? 'down' : 'up') : (dc > 0 ? 'right' : 'left');
          if (canWalk(s, alt)) return { dir: alt };
          for (var w = 0; w < 4; w++) { if (canWalk(s, DIRS[w])) return { dir: DIRS[w] }; }
          return { dir: 'right' };
        });
      })(tgt);
    }
    steps.push(function(s) { return atomBombAndRun(s) || { dir: 'down' }; });
    steps.push({ dir: 'down' });
    steps.push({ dir: 'right' });
    return steps;
  }

  function chainBrick(st) {
    if (!st.around) return null;
    var brickDir = null;
    for (var i = 0; i < 4; i++) {
      if (st.around[DIRS[i]] === '砖') { brickDir = DIRS[i]; break; }
    }
    if (!brickDir) return null;
    var flee = findFlee(st, st.col, st.row);
    if (!flee) return null;
    return [
      { dir: flee, bomb: true },
      { dir: flee },
      { dir: (flee === 'up' || flee === 'down') ? 'right' : 'down' }
    ];
  }

  function chainWander(st) {
    var ds = dangerSet(st);
    var es = {};
    (st.enemies||[]).forEach(function(e){ es[e.col+','+e.row] = 1; });
    var best = null, bestScore = -999;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      if (!canWalk(st, d)) continue;
      var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
      var key = nc+','+nr;
      var score = 0;
      if (!ds[key]) score += 10;
      if (!es[key]) score += 5;
      (st.enemies||[]).forEach(function(e){ score += Math.abs(e.col - nc) + Math.abs(e.row - nr); });
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (!best) best = 'right';
    return [
      { dir: best },
      { dir: best },
      { dir: (best === 'left' || best === 'right') ? 'down' : 'right' }
    ];
  }

  function pickChain(st) {
    var me = st.col + ',' + st.row;
    var ds = dangerSet(st);
    if (ds[me] || st.inDanger || (st.bombs||[]).length > 0) return { steps: chainFlee(st), name: 'FLEE' };
    var minDist = 999;
    (st.enemies||[]).forEach(function(e){
      var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
      if (d < minDist) minDist = d;
    });
    if (minDist <= 4) {
      var c = chainHunt(st);
      if (c) return { steps: c, name: 'HUNT' };
    }
    if (st.around) {
      for (var i = 0; i < 4; i++) {
        if (st.around[DIRS[i]] === '砖') {
          var c2 = chainBrick(st);
          if (c2) return { steps: c2, name: 'BRICK' };
        }
      }
    }
    return { steps: chainWander(st), name: 'WANDER' };
  }

  // ===== 主决策（无递归）=====
  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    // 没有当前链 → 选
    if (!currentChain || currentChain.idx >= currentChain.steps.length) {
      var pick = pickChain(st);
      if (!pick.steps || pick.steps.length === 0) {
        for (var i = 0; i < 4; i++) { if (canWalk(st, DIRS[i])) return { dir: DIRS[i] }; }
        return { dir: 'down' };
      }
      currentChain = { steps: pick.steps, idx: 0, name: pick.name };
    }

    // 执行当前步
    var action = currentChain.steps[currentChain.idx];
    currentChain.idx++;

    // 如果 action 是函数（HUNT 的靠近步），执行它
    if (typeof action === 'function') {
      var result = action(st);
      if (!result) {
        currentChain = null;
        for (var j = 0; j < 4; j++) { if (canWalk(st, DIRS[j])) return { dir: DIRS[j] }; }
        return { dir: 'down' };
      }
      return result;
    }

    // 如果是固定动作，检查能不能走
    if (action.dir && !canWalk(st, action.dir)) {
      currentChain = null;
      for (var k = 0; k < 4; k++) { if (canWalk(st, DIRS[k])) return { dir: DIRS[k] }; }
      return { dir: 'down' };
    }

    return action;
  };

  window.__bmStats = function() {
    return {
      chain: currentChain ? (currentChain.name + ' ' + currentChain.idx + '/' + currentChain.steps.length) : 'none',
      cd: bombCd
    };
  };
})();
