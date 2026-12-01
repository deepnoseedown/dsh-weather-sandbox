// ═══════════════════════════════════════════════════════════
// 技能自测：flee
// ═══════════════════════════════════════════════════════════
//
// 在浏览器里跑（node 里也能跑，因为 base.js 只依赖 window 对象）。
// 不需要启动游戏 —— 给假的 state 就能测。
//
// 用法（浏览器控制台）：
//   <script src=".../lib/base.js"></script>
//   <script src=".../skills/flee.js"></script>
//   <script src=".../skills/_test-flee.js"></script>
//   __bm.testFlee()
//
// 这是技能「能被单独迭代」的前提：
// 改完 flee.js，不用跑整局，几毫秒就知道有没有改坏。
// ═══════════════════════════════════════════════════════════

(function () {
  window.__bm = window.__bm || {};

  // 造一个 9x9 的假地图，默认全空地
  function makeState(opts) {
    opts = opts || {};
    var grid = [];
    for (var y = 0; y < 9; y++) {
      var row = '';
      for (var x = 0; x < 9; x++) row += '.';
      grid.push(row);
    }
    // 中间是我
    grid[4] = grid[4].slice(0, 4) + '*' + grid[4].slice(5);

    var st = {
      col: opts.col === undefined ? 5 : opts.col,
      row: opts.row === undefined ? 5 : opts.row,
      grid: grid,
      bombs: opts.bombs || [],
      enemies: [],
      door: null,
      powerUp: null,
      powers: [],
      inDanger: opts.inDanger,
    };

    // 在 grid 上打标记：'#' 砖
    (opts.walls || []).forEach(function (w) {
      // w 是相对偏移 [dx, dy]，相对中心 (4,4)
      var gy = 4 + w[1], gx = 4 + w[0];
      if (gy < 0 || gy > 8 || gx < 0 || gx > 8) return;
      var g = st.grid[gy];
      st.grid[gy] = g.slice(0, gx) + '#' + g.slice(gx + 1);
    });

    return st;
  }

  var results = [];
  function check(name, cond, detail) {
    results.push({ name: name, pass: !!cond, detail: detail || '' });
  }

  function run() {
    results = [];
    var flee = window.__bm.flee;
    if (typeof flee !== 'function') {
      return [{ name: 'flee 未加载', pass: false, detail: '' }];
    }

    // ── 用例 1：没炸弹，不该接管
    (function () {
      var st = makeState();
      var r = flee(st);
      check('无炸弹 → 返回 null（不接管）', r === null, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 2：脚下有雷（火力 0，只炸自己那格）→ 必须逃
    (function () {
      // 我在 (5,5)，炸弹也在 (5,5)
      var st = makeState({ bombs: [{ col: 5, row: 5, power: 0 }] });
      var r = flee(st);
      check('脚下有雷 → 给出逃命方向', r && r.dir, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 3：隔壁有雷，我不在范围内（power=0）→ 不该接管
    (function () {
      var st = makeState({ bombs: [{ col: 6, row: 5, power: 0 }] });
      var r = flee(st);
      check('隔壁有雷但我不在范围 → 返回 null', r === null, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 4：隔壁有雷，火力 1，我在范围内 → 逃
    (function () {
      var st = makeState({ bombs: [{ col: 6, row: 5, power: 1 }] });
      var r = flee(st);
      check('火力1 隔壁雷覆盖我 → 逃', r && r.dir, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 5：走廊里，紧邻格也在爆炸范围内，但再往外一格安全
    //    这是「只看一步会误判无路可逃」的关键场景
    (function () {
      // 我在中间，左边是雷，火力 2
      // 地图：左边两格被炸，右边是空地
      var st = makeState({ bombs: [{ col: 3, row: 5, power: 2 }] });
      var r = flee(st);
      check('走廊场景 → 能找到多步逃路', r && r.dir, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 6：四面全是砖 + 脚下有雷 → 无路可走，允许返回 null 或任意方向
    (function () {
      var st = makeState({
        bombs: [{ col: 5, row: 5, power: 1 }],
        walls: [[1, 0], [-1, 0], [0, 1], [0, -1]],
      });
      var r = flee(st);
      // 不应该抛异常；返回什么都可以接受
      check('绝境 → 不崩溃', true, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 7：逃命方向必须是能走的方向
    (function () {
      var st = makeState({
        bombs: [{ col: 5, row: 5, power: 1 }],
        walls: [[1, 0]],   // 右边是砖
      });
      var r = flee(st);
      var ok = r && r.dir !== 'right';
      check('逃命不会往砖上撞', ok, 'got=' + JSON.stringify(r));
    })();

    // ── 用例 8：wants() 和 flee() 的判断一致
    (function () {
      var st1 = makeState();
      var st2 = makeState({ bombs: [{ col: 5, row: 5, power: 0 }] });
      check('wants() 安全时 false', flee.wants(st1) === false);
      check('wants() 危险时 true', flee.wants(st2) === true);
    })();

    return results;
  }

  window.__bm.testFlee = function () {
    var r = run();
    var pass = r.filter(function (x) { return x.pass; }).length;
    var fail = r.length - pass;
    console.log('=== flee 自测 ' + pass + '/' + r.length + ' 通过 ===');
    r.forEach(function (x) {
      console.log((x.pass ? '  ✅ ' : '  ❌ ') + x.name + (x.pass ? '' : '   [' + x.detail + ']'));
    });
    if (fail) console.warn(fail + ' 个失败');
    return { pass: pass, total: r.length, fail: fail, results: r };
  };
})();
