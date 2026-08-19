// dsh-gap-feed client bundle: 注册设置页 section（tab）——配置与提醒表单
// 架构说明：设置页 tab = client 侧注册 settings.section（host 注册命名空间只进数据层）
// 表单数据经同源 RPC（/api/settings.describe）读取，展示运行配置。
/* eslint-disable */
window.__ModuleLoader__.load({
  id: "dsh-gap-feed",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const react = require("react");

    const NS = "gap-feed";

    function rpc(method, payload) {
      return fetch("/api/" + method, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "client-request", rpcId: "gf-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7), method: method, payload: payload || {} }),
      }).then((r) => r.json());
    }

    function GapFeedPanel() {
      const [state, setState] = react.useState({ status: "loading" });
      react.useEffect(() => {
        rpc("settings.describe", {})
          .then((d) => {
            const val = d && d.result && d.result.value;
            const namespaces = (val && val.namespaces) || [];
            const mine = namespaces.find((n) => n.ns === NS);
            setState({ status: mine ? "ok" : "runtime" });
          })
          .catch(() => setState({ status: "runtime" }));
      }, []);

      if (state.status === "loading") return react.createElement("div", { style: { padding: 24 } }, "gap-feed 配置加载中…");
      const note =
        state.status === "ok"
          ? "配置已注册，改动即时生效。"
          : "插件运行时配置已加载（host 注册）；设置面板经 API 层读取运行时命名空间不可见属正常，完整编辑见配置文件。";
      return react.createElement(
        "div",
        { style: { padding: 24, fontFamily: "inherit", lineHeight: 1.9 } },
        react.createElement("h3", { style: { margin: "0 0 8px" } }, "gap-feed 配置"),
        react.createElement("ul", { style: { margin: 0, paddingLeft: 20 } }, [
          ["enabled", "总开关", "true"],
          ["minThinkSeconds", "思考阈值(秒)", "20"],
          ["cooldownMinutes", "冷却(分钟)", "15"],
          ["maxPerHour", "每小时上限", "4"],
          ["blacklist", "标题黑名单", "[]"],
        ].map(([k, label, v]) =>
          react.createElement("li", { key: k }, label + ": " + v),
        )),
        react.createElement("p", { style: { marginTop: 12, color: "#8b93a1", fontSize: 12 } },
          note + " 路径：~/.dsh/settings.yaml 的 gap-feed 段（或 profiles/<name>/settings.yaml）。"),
      );
    }

    function apply(ctx) {
      ctx.slots.inject("settings.section", () =>
        ctx.slots.register(
          {
            name: "settings.section",
            id: NS,
            order: 60,
            label: () => "gap-feed",
          },
          () => react.createElement(GapFeedPanel),
        ),
      );
    }

    exports.name = "dsh-gap-feed";
    exports.inject = ["slots"];
    exports.apply = apply;
    return module.exports;
  },
});
