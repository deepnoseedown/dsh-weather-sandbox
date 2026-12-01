// ═══════════════════════════════════════════════════════════
// 技能：紧急逃命 (flee)
// ═══════════════════════════════════════════════════════════
//
// 只做一件事：**我现在危险吗？危险就给出逃命方向。**
//
//   输入：state（完整状态，见 AI-PLAYING-GUIDE 的 schema）
//   输出：{ dir: 'right' }   —— 往哪逃
//         null               —— 我不安全，不归我管
//
// 不负责：寻路、放雷、找门、躲敌人。那些是别的技能。
//
// ── 为什么逃命要单独封装成一个技能 ──
// 它优先级最高（命没了什么都没意义）、逻辑独立（只看爆炸范围）、
// 而且最常被所有策略复用。混在 13KB 的大策略里，改一次要读半天。
//
// ── 判断原则 ──
// 1. 脚下危险 → 必须走
// 2. 走到的地方还可能危险 → 继续找，直到走出所有爆炸范围
// 3. 实在无路可逃 → 往「安全方向最多」的地方挪（少活一会儿也比站着强）
//
// 依赖：lib/base.js（一定要先加载）
// ═══════════════════════════════════════════════════════════

(function () {
  window.__bm = window.__bm || {};
  if (!window.__bm.lib) {
    // 没加载库就自己报错，别静默失败 —— 静默失败最难查
    window.__bm.flee = function () {
      throw new Error('flee: 需要先加载 lib/base.js');
    };
    return;
  }

  var L = window.__bm.lib;

  function flee(st) {
    if (!st || !st.grid || !st.grid.length) return null;

    var here = L.dangerous(st, st.col, st.row);
    if (!here) return null;               // 不危险，不归我管

    // ① 优先：能走出所有爆炸范围的多步路径
    var esc = L.escapeStep(st, st.col, st.row);
    if (esc) return { dir: esc };

    // ② 走不出爆炸区：退而求其次，选「下一步不那么死」的方向
    //    判据：下一步之后，还能走的方向有几个。越多越有活路。
    var best = null, bestScore = -1;
    var dirs = L.walkDirs(st, st.col, st.row);
    for (var i = 0; i < dirs.length; i++) {
      var d = dirs[i];
      var dv = L.DELTA[d];
      var nc = st.col + dv[0], nr = st.row + dv[1];
      var ndanger = L.dangerous(st, nc, nr);
      // 下一步的危险格减去后手：能走出几步算几步
      var next = L.safeDirs(st, nc, nr).length;
      var score = (ndanger ? 0 : 100) + next;
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (best) return { dir: best };

    // ③ 四面楚歌：至少别站着不动（站着必死，挪一格还有万一）
    if (dirs.length) return { dir: dirs[0] };

    return null;
  }

  // 附加：这个技能现在「该不该接管」
  // 策略可以用它来判断优先级，而不必自己再算一遍危险
  flee.wants = function (st) {
    if (!st || !st.grid || !st.grid.length) return false;
    return L.dangerous(st, st.col, st.row);
  };

  // 附加：当前危险程度（0=安全，数字越大越危险）
  // 策略可用来决定「值不值得冒险」
  flee.severity = function (st) {
    if (!st || !st.grid || !st.grid.length) return 0;
    if (!L.dangerous(st, st.col, st.row)) return 0;
    var safe = L.safeDirs(st, st.col, st.row).length;
    return 10 - safe;                     // 能走的安全方向越少，越危险
  };

  window.__bm.flee = flee;
})();
