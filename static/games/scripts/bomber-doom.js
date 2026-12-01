// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  炸弹人 · 原子招式表  v5
// ============================================================
//  v4 实测：2 颗雷，没死，但最后「连续返回 null 僵住」，位置 (3,5)，只剩左路。
//
//  根因：撤离时选了个死胡同式的落点 —— 只有 1 个出口，而那出口正好在爆区里。
//        雷一炸，路就全封了。所有原子都返回 null → 僵住。
//
//  v5 三条硬规则：
//    1) 撤离落点必须有 ≥2 个出口（1 个不够，那是死胡同）
//    2) 落点必须「能回到开阔地」—— 从落点再走 2 步，还有安全格
//    3) 所有原子都失败时，明确返回「原地等」，不许 null 僵住
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;
  var SAFE_STEPS = 3;

  var BROKEN = {};
  var BOMBED = {};

  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function stand(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    return 1;
  }
  function bombLimit(st) {
    if (typeof st.bombLimit === 'number' && st.bombLimit > 0) return st.bombLimit;
    return 1;
  }
  function blastOf(st, c, r) {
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
  function dangerSet(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var m = blastOf(st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function hot(st, c, r) { return !!dangerSet(st)[c + ',' + r]; }

  function freshBricks(st, c, r) {
    var p = fire(st), out = [];
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#') {
          if (!BROKEN[nc + ',' + nr]) out.push({ col: nc, row: nr });
          break;
        }
        if (ch === ' ' || ch === 'X') break;
      }
    }
    return out;
  }
  function freshEnemies(st, c, r) {
    var p = fire(st), n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, c + d[0] * k, r + d[1] * k);
        if (ch === 'b' || ch === 'o' || ch === 'E') { n++; break; }
        if (ch === '#' || ch === ' ' || ch === 'X') break;
      }
    }
    return n;
  }

  // 落点质量：出口数 + 2 步内还有多少安全格
  function landingQuality(st, c, r, forbid) {
    if (!stand(st, c, r)) return -1;
    if (forbid[c + ',' + r]) return -1;
    var exits = 0, depth2 = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var nc = c + d[0], nr = r + d[1];
      if (!stand(st, nc, nr)) continue;
      exits++;
      if (!forbid[nc + ',' + nr]) depth2++;
    }
    return exits + depth2 * 2;
  }

  // 撤离第一步：落点必须 exits>=2 且 depth2>=1
  function escapeFirstStep(st, c, r) {
    var forbid = dangerSet(st);
    var mine = blastOf(st, c, r);
    for (var k in mine) forbid[k] = 1;

    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    var bestFirst = null, bestQ = -1;

    while (h < q.length && h < 700) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && dd >= 2) {
        var exits = 0, depth2 = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (!stand(st, n0c, n0r)) continue;
          exits++;
          if (!forbid[n0c + ',' + n0r]) depth2++;
        }
        if (exits >= 2 && depth2 >= 1) {
          var qq = exits + depth2 * 2 - dd;
          if (qq > bestQ) { bestQ = qq; bestFirst = f; }
        }
      }
      if (dd >= SAFE_STEPS + 1) continue;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return bestFirst;
  }

  function stepTo(st, tc, tr) {
    var forbid = dangerSet(st);
    if (st.col === tc && st.row === tr) return null;
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 800) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        if (forbid[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }
  function distTo(st, tc, tr) {
    var forbid = dangerSet(st);
    if (st.col === tc && st.row === tr) return 0;
    var q = [[st.col, st.row, 0]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 800) {
      var cur = q[h++], cc = cur[0], rr = cur[1], dd = cur[2];
      if (cc === tc && rr === tr) return dd;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr) || forbid[key]) continue;
        seen[key] = 1;
        q.push([nc, nr, dd + 1]);
      }
    }
    return Infinity;
  }

  function FLEE(st) {
    if (!hot(st, st.col, st.row)) return null;
    var forbid = dangerSet(st);
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (f && !forbid[cc + ',' + rr]) return { dir: f, skill: 'FLEE' };
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }

  function WAIT(st) {
    if (!(st.bombs && st.bombs.length)) return null;
    var ds = dangerSet(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      if (stand(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i], skill: 'WAIT' };
    }
    return { dir: null, skill: 'WAIT' };
  }

  function BREAK(st) {
    if (st.bombs && st.bombs.length >= bombLimit(st)) return null;
    var fresh = freshBricks(st, st.col, st.row);
    if (!fresh.length) return null;
    if ((BOMBED[st.col + ',' + st.row] || 0) >= 2) return null;
    var esc = escapeFirstStep(st, st.col, st.row);
    if (!esc) return null;
    BOMBED[st.col + ',' + st.row] = (BOMBED[st.col + ',' + st.row] || 0) + 1;
    for (var i = 0; i < fresh.length; i++) BROKEN[fresh[i].col + ',' + fresh[i].row] = 1;
    return { dir: esc, bomb: true, skill: 'BREAK' };
  }

  function KILL(st) {
    if (st.bombs && st.bombs.length >= bombLimit(st)) return null;
    if (freshEnemies(st, st.col, st.row) === 0) return null;
    var esc = escapeFirstStep(st, st.col, st.row);
    if (!esc) return null;
    return { dir: esc, bomb: true, skill: 'KILL' };
  }

  function SEEK_BRICK(st) {
    if (st.bombs && st.bombs.length) return null;
    var best = null, bestD = Infinity;
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] !== '#') continue;
        var bc = st.col - R + gx, br = st.row - R + gy;
        if (BROKEN[bc + ',' + br]) continue;
        for (var a = 0; a < 4; a++) {
          var d = DELTA[DIRS[a]];
          var tc = bc + d[0], tr = br + d[1];
          if (!stand(st, tc, tr)) continue;
          if (!escapeFirstStep(st, tc, tr)) continue;
          var dd = distTo(st, tc, tr);
          if (dd < bestD) { bestD = dd; best = { col: tc, row: tr }; }
        }
      }
    }
    if (!best || bestD === Infinity) return null;
    if (best.col === st.col && best.row === st.row) return null;
    var dir = stepTo(st, best.col, best.row);
    if (dir) return { dir: dir, skill: 'SEEK-BRICK' };
    return null;
  }

  function SEEK_ENEMY(st) {
    if (st.bombs && st.bombs.length) return null;
    var best = null, bestD = Infinity;
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        var ch = st.grid[gy][gx];
        if (!(ch === 'b' || ch === 'o' || ch === 'E')) continue;
        var ec = st.col - R + gx, er = st.row - R + gy;
        for (var a = 0; a < 4; a++) {
          var d = DELTA[DIRS[a]];
          var tc = ec + d[0], tr = er + d[1];
          if (!stand(st, tc, tr)) continue;
          if (!escapeFirstStep(st, tc, tr)) continue;
          var dd = distTo(st, tc, tr);
          if (dd < bestD) { bestD = dd; best = { col: tc, row: tr }; }
        }
      }
    }
    if (!best || bestD === Infinity) return null;
    if (best.col === st.col && best.row === st.row) return null;
    var dir = stepTo(st, best.col, best.row);
    if (dir) return { dir: dir, skill: 'SEEK-ENEMY' };
    return null;
  }

  function FETCH(st) {
    var targets = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') targets.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    if (st.door && st.door.revealed) targets.push({ col: st.door.col, row: st.door.row });
    if (!targets.length) return null;
    var best = null, bestD = Infinity;
    for (var i = 0; i < targets.length; i++) {
      var dd = distTo(st, targets[i].col, targets[i].row);
      if (dd < bestD) { bestD = dd; best = targets[i]; }
    }
    if (!best || bestD === Infinity) return null;
    var dir = stepTo(st, best.col, best.row);
    if (dir) return { dir: dir, skill: 'FETCH' };
    return null;
  }

  var lastSkill = '';
  var log = [];

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;

    var seq = [FLEE, WAIT, KILL, BREAK, FETCH, SEEK_ENEMY, SEEK_BRICK];
    for (var i = 0; i < seq.length; i++) {
      var act;
      try { act = seq[i](st); } catch (e) { act = null; }
      if (act && act.dir) {
        if (act.skill !== lastSkill) {
          lastSkill = act.skill;
          log.push(act.skill);
          if (log.length > 24) log.shift();
        }
        return { dir: act.dir, bomb: !!act.bomb };
      }
    }

    // 兜底：往任何一个能走的格子挪，绝不返回 null
    var ds = dangerSet(st);
    for (var j = 0; j < 4; j++) {
      var d = DELTA[DIRS[j]];
      var nc = st.col + d[0], nr = st.row + d[1];
      if (stand(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[j] };
    }
    // 连安全格都没有 → 说明在雷区，随便往能走的地方冲
    for (var k = 0; k < 4; k++) {
      var d2 = DELTA[DIRS[k]];
      if (stand(st, st.col + d2[0], st.row + d2[1])) return { dir: DIRS[k] };
    }
    // 真的动不了 —— 至少返回一个方向，让引擎自己判阻挡
    return { dir: 'down' };
  };

  window.__bomberSkillLog = function () { return log.slice(); };
})();
