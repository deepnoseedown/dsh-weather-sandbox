// ═══════════════════════════════════════════════════════════
// 策略 v4：只依赖反馈层
// ═══════════════════════════════════════════════════════════
//
// 之前所有失败的共同原因：策略靠「猜地图」决定方向，
// 但它猜错了（把门当通路、把越界当空地），而且不知道猜错。
//
// 这一版不问地图，只问一件事：
//   「上一拍我按了什么？动了吗？」
//
//   st.last = { dir, bomb, moved, from, to, stuckCount }
//
// 规则：
//   1. 按了方向但没动 → 这个方向不通，记下来，换一个
//   2. 动了 → 继续这个方向（保持惯性，不要每拍改主意）
//   3. 四个方向都试过都不通 → 清空记录，重新试
//
// 这是最朴素的「试错」，不依赖任何地图判断。
// ═══════════════════════════════════════════════════════════

window.__bomberDecide = (function () {
  var DIRS = ['right', 'down', 'left', 'up'];

  var S = {
    dir: null,          // 当前坚持的方向
    blocked: {},        // 被证伪的方向 {'right': true}
    tried: 0,           // 连续尝试失败次数
  };

  function resetBlocked() {
    S.blocked = {};
    S.tried = 0;
  }

  return function decide(st) {
    if (!st || !st.grid || !st.grid.length) return null;

    var last = st.last || null;
    var moved = last ? last.moved : false;
    var lastDir = last ? last.dir : null;

    // ── 反馈处理：上一拍按了方向，但没动
    if (lastDir && last && last.stuckCount > 0 && !moved) {
      S.blocked[lastDir] = true;
      if (S.dir === lastDir) S.dir = null;   // 放弃这个方向
      S.tried += 1;
    }

    // 上一拍动了：说明方向有效，继续走（惯性）
    if (moved && lastDir) {
      S.dir = lastDir;
      S.tried = 0;
      return { dir: S.dir };
    }

    // ── 选一个还没被证伪的方向
    if (S.dir && !S.blocked[S.dir]) {
      return { dir: S.dir };
    }

    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      if (S.blocked[d]) continue;
      S.dir = d;
      return { dir: d };
    }

    // ── 四个方向都被证伪：说明真的没路，清空重来
    //    （卡死时这是唯一出路：可能只是暂时被敌人/炸弹挡了）
    resetBlocked();
    S.dir = DIRS[0];
    return { dir: S.dir };
  };
})();
