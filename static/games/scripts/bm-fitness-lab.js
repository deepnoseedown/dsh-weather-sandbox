// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bm-fitness-lab v5 —— 用游戏的时钟，不用我自己的
// ============================================================
//  v1~v4 全栽在同一件事：我加「全局计数器」，它总是不生效。
//  要么被重置，要么没写上，要么被别的 return 跳过。
//
//  v5 换思路：**用 st.time（游戏自带的剩余秒数）当闹钟。**
//    开局 200 秒，到 165 秒 = 已经过了 35 秒 ≈ 35 拍，换人。
//    这个值游戏自己维护，我改不坏。
//
//  同时抄一个更简单的办法：**同一个方向连续返回 6 次 → 立刻换人。**
//  不依赖任何累计状态，只看「上一步是不是同一方向」。
//
//  教训（要写进手册）：
//    游戏已经给你可靠时钟了，别在旁边自己造表。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  var SEC_LIMIT = 35;        // 用游戏时钟：跑 35 秒换人
  var SAME_DIR_LIMIT = 6;    // 同一方向连续 6 次 → 换人

  var GENE_RANGES = {
    bombThreshold: [0.1, 1.0],
    seekRange: [2, 10],
    escapeMargin: [1, 3],
    pickupBias: [0, 3],
    stuckLimit: [2, 8]
  };
  var GENE_KEYS = ['bombThreshold', 'seekRange', 'escapeMargin', 'pickupBias', 'stuckLimit'];

  function randomGene() {
    var g = {};
    for (var i = 0; i < GENE_KEYS.length; i++) {
      var k = GENE_KEYS[i], r = GENE_RANGES[k];
      g[k] = r[0] + Math.random() * (r[1] - r[0]);
    }
    return g;
  }
  function cross(a, b) {
    var g = {};
    for (var i = 0; i < GENE_KEYS.length; i++) g[GENE_KEYS[i]] = (a[GENE_KEYS[i]] + b[GENE_KEYS[i]]) / 2;
    return g;
  }
  function mutate(g) {
    for (var i = 0; i < GENE_KEYS.length; i++) {
      var k = GENE_KEYS[i], r = GENE_RANGES[k];
      if (Math.random() < 0.3) g[k] += (Math.random() * 2 - 1) * (r[1] - r[0]) * 0.1;
      if (g[k] < r[0]) g[k] = r[0];
      if (g[k] > r[1]) g[k] = r[1];
    }
    return g;
  }

  function fitA(s) { return s.breaks * 10 + s.kills * 30 - s.deaths * 200; }
  function fitB(s) { return s.seconds * 4 + s.breaks * 3 - s.deaths * 50; }

  var LAB = window.__bmLab;
  if (!LAB || LAB.version !== 5) {
    LAB = window.__bmLab = {
      version: 5, gen: 0, idx: 0, pop: [], results: [], rounds: [],
      champA: null, champB: null, gameNo: 0
    };
    for (var i0 = 0; i0 < 4; i0++) LAB.pop.push(randomGene());
  }
  var GENES = LAB.pop[LAB.idx] || LAB.pop[0];

  // ===== 本局 =====
  var RUN = {
    startTime: -1, seconds: 0,
    breaks: 0, kills: 0, pickups: 0, deaths: 0, stuck: 0, bombs: 0,
    lastBricks: -1, lastEnemies: -1, lastLives: -1,
    lastPowers: -1, bombCd: 0,
    lastDir: '', sameDir: 0
  };

  function at(s, c, r) {
    var gx = c - (s.col - R), gy = r - (s.row - R);
    var g = s.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function stand(s, c, r) {
    var ch = at(s, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function fire(s) {
    if (typeof s.fire === 'number' && s.fire > 0) return s.fire;
    if (typeof s.firepower === 'number' && s.firepower > 0) return s.firepower;
    return 1;
  }
  function blast(s, c, r) {
    var p = fire(s), out = {}; out[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(s, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        out[nc + ',' + nr] = 1;
      }
    }
    return out;
  }
  function danger(s) {
    var a = {};
    for (var i = 0; i < (s.bombs || []).length; i++) {
      var m = blast(s, s.bombs[i].col, s.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function escapeFirst(s, c, r) {
    var margin = Math.round(GENES.escapeMargin);
    var forbid = danger(s), mine = blast(s, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {}, h = 0, t2 = null, t3 = null;
    seen[c + ',' + r] = 1;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) {
        var manh = Math.abs(cc - c) + Math.abs(rr - r), exits = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (stand(s, n0c, n0r) && !forbid[n0c + ',' + n0r]) exits++;
        }
        if (manh >= margin && exits >= 1) return f;
        if (manh >= 1 && exits >= 1 && !t2) t2 = f;
        if (!t3) t3 = f;
      }
      if (dd >= 4) continue;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(s, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return t2 || t3 || null;
  }
  function reachMap(s) {
    var ds = danger(s), dist = {}, first = {};
    dist[s.col + ',' + s.row] = 0;
    var q = [[s.col, s.row, null]], h = 0;
    while (h < q.length && h < 600) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      var key = cc + ',' + rr, dcur = dist[key];
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], k2 = nc + ',' + nr;
        if (dist[k2] !== undefined) continue;
        if (!stand(s, nc, nr) || ds[k2]) continue;
        dist[k2] = dcur + 1; first[k2] = f || DIRS[n];
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return { dist: dist, first: first };
  }
  function scanEnemies(s) {
    var out = [];
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++) {
        var ch = s.grid[gy][gx];
        if (ch === 'b' || ch === 'o' || ch === 'E') out.push({ col: s.col - R + gx, row: s.row - R + gy });
      }
    return out;
  }
  function scanPickups(s) {
    var out = [];
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '+') out.push({ col: s.col - R + gx, row: s.row - R + gy });
    return out;
  }
  function countBricks(s) {
    var n = 0;
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '#') n++;
    return n;
  }
  function curTime(s) {
    if (typeof s.time === 'number') return s.time;
    return -1;
  }

  function resetRun(s) {
    RUN = {
      startTime: curTime(s), seconds: 0,
      breaks: 0, kills: 0, pickups: 0, deaths: 0, stuck: 0, bombs: 0,
      lastBricks: -1, lastEnemies: -1, lastLives: -1,
      lastPowers: -1, bombCd: 0,
      lastDir: '', sameDir: 0
    };
  }

  function finish(reason) {
    var rec = {
      gene: JSON.parse(JSON.stringify(GENES)),
      A: fitA(RUN), B: fitB(RUN), reason: reason,
      b: RUN.breaks, k: RUN.kills, p: RUN.pickups, d: RUN.deaths, sec: RUN.seconds
    };
    LAB.results.push(rec);
    LAB.idx++;
    LAB.gameNo++;

    if (LAB.idx >= LAB.pop.length) {
      var byA = LAB.results.slice().sort(function (x, y) { return y.A - x.A; });
      var byB = LAB.results.slice().sort(function (x, y) { return y.B - x.B; });
      LAB.champA = byA[0];
      LAB.champB = byB[0];
      LAB.rounds.push({
        gen: LAB.gen,
        champA: { A: byA[0].A, B: byA[0].B, b: byA[0].b, k: byA[0].k, sec: byA[0].sec },
        champB: { A: byB[0].A, B: byB[0].B, b: byB[0].b, k: byB[0].k, sec: byB[0].sec },
        sameWinner: (byA[0].A === byB[0].A && byA[0].B === byB[0].B)
      });
      LAB.gen++;
      var next = [byA[0].gene, byA[1] ? byA[1].gene : byA[0].gene];
      while (next.length < LAB.pop.length) next.push(mutate(cross(byA[0].gene, byA[1] ? byA[1].gene : byA[0].gene)));
      LAB.pop = next;
      LAB.idx = 0;
      LAB.results = [];
    }
    GENES = LAB.pop[LAB.idx] || LAB.pop[0];
    RUN = null;    // 下一拍第一次调用时重建
  }

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;

    // 本局还没建 → 用游戏时钟开表
    if (!RUN) resetRun(s);

    var lives = (typeof s.lives === 'number') ? s.lives : 3;

    // ===== 死亡 → 换人 =====
    if (RUN.lastLives >= 0 && lives < RUN.lastLives) {
      RUN.deaths += (RUN.lastLives - lives);
      finish('death');
      return null;
    }

    // ===== 用游戏时钟判超时 =====
    var t = curTime(s);
    if (t >= 0 && RUN.startTime >= 0) {
      RUN.seconds = RUN.startTime - t;
      if (RUN.seconds >= SEC_LIMIT) {
        finish('time');
        return null;
      }
    }

    // ===== 同一方向连续太多次 → 换人 =====
    if (RUN.sameDir >= SAME_DIR_LIMIT) {
      finish('stuck');
      return null;
    }

    var me = s.col + ',' + s.row;
    if (RUN.bombCd > 0) RUN.bombCd--;

    var bricks = countBricks(s);
    var enemies = scanEnemies(s).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    if (RUN.lastPowers >= 0 && powers > RUN.lastPowers) RUN.pickups += (powers - RUN.lastPowers);
    if (RUN.lastBricks >= 0 && bricks < RUN.lastBricks) RUN.breaks += (RUN.lastBricks - bricks);
    if (RUN.lastEnemies >= 0 && enemies < RUN.lastEnemies) RUN.kills += (RUN.lastEnemies - enemies);

    RUN.lastBricks = bricks; RUN.lastEnemies = enemies;
    RUN.lastLives = lives; RUN.lastPowers = powers;

    function out(dir, bomb) {
      if (dir === RUN.lastDir) RUN.sameDir++;
      else { RUN.lastDir = dir; RUN.sameDir = 0; }
      return bomb ? { dir: dir, bomb: true } : { dir: dir };
    }

    var ds = danger(s);
    if (ds[me]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = s.col + d[0], nr = s.row + d[1];
        if (stand(s, nc, nr) && !ds[nc + ',' + nr]) return out(DIRS[i]);
      }
      for (var j = 0; j < 4; j++) {
        var dj = DELTA[DIRS[j]];
        if (stand(s, s.col + dj[0], s.row + dj[1])) return out(DIRS[j]);
      }
      return out('down');
    }
    if ((s.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = s.col + da[0], nra = s.row + da[1];
        if (stand(s, na, nra) && !ds[na + ',' + nra]) return out(DIRS[a]);
      }
      return out('down');
    }

    var rm = reachMap(s);

    var ps = scanPickups(s);
    if (ps.length && GENES.pickupBias > 0.5) {
      var pk = null, pkd = Infinity;
      for (var pi = 0; pi < ps.length; pi++) {
        var dk = rm.dist[ps[pi].col + ',' + ps[pi].row];
        if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[pi]; }
      }
      if (pk) {
        var fp = rm.first[pk.col + ',' + pk.row];
        if (fp) return out(fp);
      }
    }

    if (RUN.bombCd === 0 && Math.random() < GENES.bombThreshold) {
      var es = scanEnemies(s), b = blast(s, s.col, s.row);
      var near = 0, brickNear = 0;
      for (var ei = 0; ei < es.length; ei++) if (b[es[ei].col + ',' + es[ei].row]) near++;
      for (var bi = 0; bi < 4; bi++) {
        var dbb = DELTA[DIRS[bi]];
        if (at(s, s.col + dbb[0], s.row + dbb[1]) === '#') { brickNear = 1; break; }
      }
      if (near > 0 || brickNear > 0) {
        var e0 = escapeFirst(s, s.col, s.row);
        if (e0) { RUN.bombCd = 3; RUN.bombs++; return out(e0, true); }
      }
    }

    var best = null, bestScore = -1e9, range = GENES.seekRange;
    for (var k2 in rm.dist) {
      if (k2 === me || rm.dist[k2] > range) continue;
      var p2 = k2.split(','), c = +p2[0], r = +p2[1];
      if (!escapeFirst(s, c, r)) continue;
      var b2 = blast(s, c, r), es2 = scanEnemies(s), kc = 0;
      for (var e2 = 0; e2 < es2.length; e2++) if (b2[es2[e2].col + ',' + es2[e2].row]) kc++;
      var bc = 0;
      for (var q2 = 0; q2 < 4; q2++) {
        var dq2 = DELTA[DIRS[q2]];
        if (at(s, c + dq2[0], r + dq2[1]) === '#') bc++;
      }
      if (kc === 0 && bc === 0) continue;
      var sc = kc * 200 + bc * 40 - rm.dist[k2] * 10;
      if (sc > bestScore) { bestScore = sc; best = { dir: rm.first[k2] }; }
    }
    if (best && best.dir) return out(best.dir);

    var farDir = null, farD = -1;
    for (var kk in rm.dist) {
      if (rm.dist[kk] > farD) { farD = rm.dist[kk]; farDir = rm.first[kk]; }
    }
    if (farDir) return out(farDir);

    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      if (stand(s, s.col + dy[0], s.row + dy[1])) return out(DIRS[y]);
    }
    return out('down');
  };

  window.__bmStats = function () {
    return {
      gen: LAB.gen, idx: LAB.idx, popSize: LAB.pop.length, gameNo: LAB.gameNo,
      genes: {
        bomb: Math.round(GENES.bombThreshold * 100) / 100,
        seek: Math.round(GENES.seekRange * 10) / 10,
        esc: Math.round(GENES.escapeMargin * 10) / 10,
        pick: Math.round(GENES.pickupBias * 10) / 10,
        stuck: Math.round(GENES.stuckLimit * 10) / 10
      },
      thisRun: RUN ? { b: RUN.breaks, k: RUN.kills, p: RUN.pickups, d: RUN.deaths, sec: RUN.seconds } : null,
      lastResult: LAB.results.length ? LAB.results[LAB.results.length - 1] : null,
      champA: LAB.champA ? { A: LAB.champA.A, B: LAB.champA.B, b: LAB.champA.b, k: LAB.champA.k, sec: LAB.champA.sec } : null,
      champB: LAB.champB ? { A: LAB.champB.A, B: LAB.champB.B, b: LAB.champB.b, k: LAB.champB.k, sec: LAB.champB.sec } : null,
      roundsDone: LAB.rounds.length,
      lastRoundSameWinner: LAB.rounds.length ? LAB.rounds[LAB.rounds.length - 1].sameWinner : null
    };
  };

  window.__bmEndGame = function () { if (RUN) finish('manual'); };
})();
