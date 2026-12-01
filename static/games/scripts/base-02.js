// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  实验 02：两个碱基 + 真正的撤离约束
// ============================================================
//  实验 01 结果：TLE 三步僵住，位置 (3,5)，唯一可走 right 是它自己的雷。
//  结论：MOVE + BOMB 两个碱基「不够」，因为缺一条约束——
//        放雷前必须证明「从现在这格，能在安全步数内真正走出爆区」。
//
//  实验 01 的 canEscape 只查「一步/两步有没有安全格」，
//  没查「走过去那一格是不是还在爆区里面」。
//
//  实验 02：canEscape 改成精确 BFS —— 返回「第几步出爆区」+「第一步朝哪」。
//           超过 2 步就不炸（3 秒引信，533ms/步，保守取 2）。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;
  var SAFE_BUDGET = 2;   // 最多两步必须出爆区

  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function walk(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function fire(st) {
    var v = st.fire;
    if (typeof v === 'number' && v > 0) return v;
    return 1;
  }
  function blast(st, c, r) {
    var p = fire(st);
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        s[nc + ',' + nr] = 1;
      }
    }
    return s;
  }
  function danger(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var m = blast(st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }

  // ==== 精确撤离：BFS 数步数，返回 {dir, steps} 或 null ====
  function escapePlan(st, c, r) {
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;

    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) {
        // 出爆区了，看这格有没有下一步（别是死胡同）
        var exits = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (walk(st, n0c, n0r) && !forbid[n0c + ',' + n0r]) exits++;
        }
        if (exits >= 1 && dd <= SAFE_BUDGET) return { dir: f, steps: dd };
      }
      if (dd >= SAFE_BUDGET) continue;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !walk(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return null;
  }

  function brickNear(st) {
    var p = fire(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, st.col + d[0] * k, st.row + d[1] * k);
        if (ch === '#') return true;
        if (ch === ' ' || ch === 'X') break;
      }
    }
    return false;
  }

  var bombCd = 0;

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var ds = danger(st);

    // 1. 在爆区 → 逃（只走）
    if (ds[st.col + ',' + st.row]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = st.col + d[0], nr = st.row + d[1];
        if (walk(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i] };
      }
      for (var j = 0; j < 4; j++) {
        var d2 = DELTA[DIRS[j]];
        if (walk(st, st.col + d2[0], st.row + d2[1])) return { dir: DIRS[j] };
      }
      return { dir: 'down' };
    }

    // 2. 场上有雷 → 只走
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (walk(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      // 没地方走就原地（返回一个方向，引擎会判阻挡）
      return { dir: 'down' };
    }

    // 3. 身边有砖 + 精确撤离可行 → 炸
    if (bombCd === 0 && brickNear(st)) {
      var plan = escapePlan(st, st.col, st.row);
      if (plan) { bombCd = 4; return { dir: plan.dir, bomb: true }; }
    }

    // 4. 走
    for (var z = 0; z < 4; z++) {
      var dz = DELTA[DIRS[z]];
      var nz = st.col + dz[0], nrz = st.row + dz[1];
      if (walk(st, nz, nrz) && !ds[nz + ',' + nrz]) return { dir: DIRS[z] };
    }
    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      if (walk(st, st.col + dy[0], st.row + dy[1])) return { dir: DIRS[y] };
    }
    return { dir: 'down' };
  };
})();
