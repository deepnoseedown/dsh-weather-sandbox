// 探针 02：只走，不放雷，看 headless 的板子和移动是否正常。
// 上来先 down，然后一直 down，直到撞墙换 right。

(function () {
  var step = 0;

  window.__bomberDecide = function (st) {
    step++;
    var canGo = st.canGo || [];
    // 优先 down，其次 right，其次 left，最后 up
    var order = ['down', 'right', 'left', 'up'];
    for (var i = 0; i < order.length; i++) {
      if (canGo.indexOf(order[i]) >= 0) return { dir: order[i] };
    }
    return { dir: 'down' };
  };
})();
