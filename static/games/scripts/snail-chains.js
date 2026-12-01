// snail-chains.js — 原子链架构
// 核心：定义几条"链"，每条链是一串固定步骤。
// 每拍只做一件事：执行当前链的下一步。
// 链做完 → 重新选链。

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];

  // ===== 状态 =====
  var currentChain = null;  // { steps: [...], idx: 0 }
  var bombCd = 0;
  var lastDir = null;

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

  // ===== 原子动作 =====
  // 每个原子返回 { dir, bomb? } 或 null（无法执行）

  function atomWalk(st, dir) {
    if (canWalk(st, dir)) return { dir: dir };
    return null;
  }

  function atomBombAndRun(st) {
    var flee = findFlee(st, st.col, st.row);
    if (flee && bombCd === 0) {
      bombCd = 5;
      return { dir: flee, bomb: true };
    }
    return null;
  }

  function atomWait(st) {
    return null; // 停一拍
  }

  // ===== 链定义 =====
  // 每条链：[step1, step2, ...]
  // step 是一个函数，接收 st，返回动作或 null

  // 链A：炸砖 + 吃道具
  function chainBrickPickup(st) {
    return [
      function(s) { // 走到砖边
        if (s.around) {
          for (var i = 0; i < 4; i++) {
            if (s.around[DIRS[i]] === '砖') return atomWalk(s, DIRS[i]);
          }
        }
        return null;
      },
      function(s) { return atomBombAndRun(s); },  // 放雷 + 跑
      function(s) { return atomWalk(s, 'down'); }, // 再走一步
      function(s) { return atomWalk(s, 'right'); }  // 吃道具（假设在右边）
    ];
  }

  // 链B：贴敌放雷
  function chainHunt(st) {
    var tgt = null, td = 999;
    (st.enemies||[]).forEach(function(e){
      var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
      if (d < td) { td = d; tgt = e; }
    });
    if (!tgt || td > 4) return null;

    var steps = [];
    // 靠近 1-2 步
    for (var i = 0; i < Math.min(td - 1, 2); i++) {
      steps.push(function(s) {
        var dc = tgt.col - s.col, dr = tgt.row - s.row;
        var pref = (Math.abs(dc) >= Math.abs(dr)) ? (dc > 0 ? 'right' : 'left') : (dr > 0 ? 'down' : 'up');
        var r = atomWalk(s, pref);
        if (!r) {
          var alt = (pref === 'right' || pref === 'left') ? (dr > 0 ? 'down' : 'up') : (dc > 0 ? 'right' : 'left');
          r = atomWalk(s, alt);
        }
        return r || { dir: 'right' };
      });
    }
    // 贴脸放雷
    steps.push(function(s) {
      return atomBombAndRun(s);
    });
    // 跑两步
    steps.push(function(s) { return atomWalk(s, 'down') || { dir: 'down' }; });
    steps.push(function(s) { return atomWalk(s, 'right') || { dir: 'right' }; });

    return steps;
  }

  // 链C：纯逃命
  function chainFlee(st) {
    var ds = dangerSet(st);
    var safe = null;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
      if (canWalk(st, d) && !ds[nc+','+nr]) { safe = d; break; }
    }
    if (!safe) safe = 'down';
    return [
      function(s) { return atomWalk(s, safe) || { dir: safe }; },
      function(s) { return atomWalk(s, safe) || { dir: safe }; },
      function(s) { return atomWalk(s, 'right') || { dir: 'right' }; }
    ];
  }

  // 链D：游走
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
      function(s) { return atomWalk(s, best) || { dir: best }; },
      function(s) { return atomWalk(s, best) || { dir: best }; },
      function(s) { return atomWalk(s, 'down') || { dir: 'down' }; }
    ];
  }

  // ===== 选链 =====
  function pickChain(st) {
    var me = st.col + ',' + st.row;
    var ds = dangerSet(st);

    // P0: 危险 → 逃命链
    if (ds[me] || st.inDanger || (st.bombs||[]).length > 0) {
      return chainFlee(st);
    }

    // P1: 敌人近 → 猎杀链
    var minDist = 999;
    (st.enemies||[]).forEach(function(e){
      var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
      if (d < minDist) minDist = d;
    });
    if (minDist <= 4) {
      var c = chainHunt(st);
      if (c) return c;
    }

    // P2: 身边有砖 → 炸砖链
    if (st.around) {
      for (var i = 0; i < 4; i++) {
        if (st.around[DIRS[i]] === '砖') {
          var flee = findFlee(st, st.col, st.row);
          if (flee) return chainBrickPickup(st);
        }
      }
    }

    // P3: 兜底 → 游走链
    return chainWander(st);
  }

  // ===== 主决策 =====
  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    // 没有当前链 → 选一条
    if (!currentChain || currentChain.idx >= currentChain.steps.length) {
      var steps = pickChain(st);
      if (!steps || steps.length === 0) {
        // 无链可选 → 随便走
        for (var i = 0; i < 4; i++) {
          if (canWalk(st, DIRS[i])) { lastDir = DIRS[i]; return { dir: DIRS[i] }; }
        }
        return { dir: 'down' };
      }
      currentChain = { steps: steps, idx: 0 };
    }

    // 执行当前步
    var action = currentChain.steps[currentChain.idx](st);
    currentChain.idx++;

    if (!action) {
      // 这步执行不了 → 跳过，重新选链
      currentChain = null;
      return window.__bomberDecide(st);
    }

    lastDir = action.dir;
    return action;
  };

  window.__bmStats = function() {
    return {
      chain: currentChain ? (currentChain.idx + '/' + currentChain.steps.length) : 'none',
      cd: bombCd
    };
  };
})();
