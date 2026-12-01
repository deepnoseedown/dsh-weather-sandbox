// probe-demo.js —— 探针通道示例（给蜗牛看的用法示范）
// ============================================================
// 第 3 条修复后新增的「旁路输出口」：脚本想 dump 任何诊断（如 st 字段结构），
// 写 window.__bmProbe = '...'，它会原样出现在 state 的「探针: ...」和 botLog 里，
// 不再需要往 dir 里塞非方向字符串（那样会崩）。
//
// 用法：
//   window.__bmProbe = JSON.stringify(Object.keys(st))   // dump st 有哪些字段
//   window.__bmDecision = 'WALK 因为 右边是空地'           // 说明这一拍为什么这么走
//   return { dir: 'right' }                                // 正常的动作
// ============================================================

window.__bomberDecide = function (st) {
  if (!st || !st.grid) return null;

  // 只 dump 一次（第一拍），后面就正常走，避免刷屏
  if (!window.__bmProbeProbeSent) {
    window.__bmProbeProbeSent = true;
    // 把 st 的顶层字段名 dump 出来，蜗牛一眼看清「state 到底有哪些字段」
    window.__bmProbe = 'st字段: ' + Object.keys(st).join(',');
    window.__bmDecision = 'WALK 演示探针通道，往右走';
  }

  // 简单策略：能往右就往右，否则往下
  return { dir: 'right' };
};
