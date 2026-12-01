// 最小技能验证：只做一件事 —— 一直往右走，直到走不动。
//
// 目的：把「策略输出 {dir:'right'} 能不能驱动角色移动」这一件事单独验出来。
// 不再有任何寻路、爆炸判断、目标选择 —— 只有一个方向。
//
// 如果这个能让角色动起来，说明策略层没问题，之前是复杂逻辑互相打架。
// 如果这个都不动，说明 runBot 的 applyAction 有问题。

window.__bomberDecide = (function () {
  var lastCol = -1;
  var stuck = 0;
  var done = false;

  return function decide(st) {
    if (!st || done) return null;

    // 检测卡住：位置连续 4 拍不变 = 走不动了
    if (st.col === lastCol) stuck += 1;
    else { stuck = 0; lastCol = st.col; }

    if (stuck >= 4) {
      done = true;
      return null;
    }

    return { dir: 'right' };
  };
})();
