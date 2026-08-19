// dsh-gap-feed client bundle：设置页「热点速递」tab
// - 注册 settings.section（tab 出现在设置页左侧）
// - 面板通过 host 侧自定义 HTTP 路由 /api/gap-feed/{get,set} 读写配置 + 提醒 CRUD
//   （绕开 dsh settings 白名单，pet 同款做法；不依赖官方包 patch）
/* eslint-disable */
window.__ModuleLoader__.load({
  id: "dsh-gap-feed",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");

    const HOUR_MS = 3600000;

    function apiGet() {
      return fetch("/api/gap-feed/get").then((r) => r.json());
    }
    function apiSet(patch) {
      return fetch("/api/gap-feed/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      }).then((r) => r.json());
    }

    // epoch ms → datetime-local 字符串（本地时区）
    function toLocalInput(ms) {
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, "0");
      return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
        "T" + p(d.getHours()) + ":" + p(d.getMinutes());
    }

    const row = { display: "flex", alignItems: "center", gap: 8, marginBottom: 10 };
    const label = { width: 150, flexShrink: 0, fontSize: 13 };
    const inputStyle = { background: "transparent", color: "inherit", border: "1px solid rgba(128,128,128,0.4)", borderRadius: 4, padding: "4px 8px" };
    const btn = { cursor: "pointer", padding: "4px 12px", border: "1px solid rgba(128,128,128,0.4)", borderRadius: 4, background: "transparent", color: "inherit" };
    const muted = { color: "#8b93a1", fontSize: 12 };

    // 数字字段：defaultValue + 失焦/回车提交（避免每次击键都往返）
    function NumField(lbl, value, commit) {
      return React.createElement("div", { style: row },
        React.createElement("label", { style: label }, lbl),
        React.createElement("input", {
          key: "n-" + value, type: "number", defaultValue: value,
          style: Object.assign({ width: 110 }, inputStyle),
          onBlur: (e) => { const n = parseInt(e.target.value, 10); if (Number.isFinite(n) && n > 0 && n !== value) commit(n); },
          onKeyDown: (e) => { if (e.key === "Enter") e.target.blur(); },
        }),
      );
    }

    // 文本字段（黑名单逗号分隔）
    function TextField(lbl, value, commit) {
      return React.createElement("div", { style: row },
        React.createElement("label", { style: label }, lbl),
        React.createElement("input", {
          key: "t-" + value, type: "text", defaultValue: value,
          style: Object.assign({ flex: 1 }, inputStyle),
          onBlur: (e) => { const v = e.target.value; if (v !== value) commit(v); },
          onKeyDown: (e) => { if (e.key === "Enter") e.target.blur(); },
        }),
      );
    }

    function ReminderRow(r, i, patch, remove) {
      return React.createElement("div",
        { style: Object.assign({}, row, { alignItems: "center", borderTop: "1px solid rgba(128,128,128,0.15)", paddingTop: 8 }) },
        React.createElement("input", { type: "checkbox", checked: !!r.done, title: "已完成", onChange: (e) => patch(i, { done: e.target.checked }) }),
        React.createElement("input", {
          key: "rt-" + (r.id || i), type: "text", defaultValue: r.text,
          style: Object.assign({ flex: 1, textDecoration: r.done ? "line-through" : "none" }, inputStyle),
          onBlur: (e) => { const t = e.target.value.trim(); if (t && t !== r.text) patch(i, { text: t }); },
          onKeyDown: (e) => { if (e.key === "Enter") e.target.blur(); },
        }),
        React.createElement("input", {
          key: "rd-" + (r.id || i), type: "datetime-local", defaultValue: toLocalInput(r.dueAt),
          style: inputStyle,
          onChange: (e) => { const ms = new Date(e.target.value).getTime(); if (Number.isFinite(ms)) patch(i, { dueAt: ms }); },
        }),
        React.createElement("input", { type: "checkbox", checked: !!r.enabled, title: "启用", onChange: (e) => patch(i, { enabled: e.target.checked }) }),
        React.createElement("button", { style: btn, title: "删除", onClick: () => remove(i) }, "✕"),
      );
    }

    function GapFeedPanel() {
      const [cfg, setCfg] = React.useState(null);
      const [reminders, setReminders] = React.useState([]);
      const [status, setStatus] = React.useState("loading");
      const [newText, setNewText] = React.useState("");

      React.useEffect(() => {
        apiGet()
          .then((d) => {
            if (!d || !d.config) { setStatus("unavailable"); return; }
            setCfg(d.config);
            setReminders(d.reminders || []);
            setStatus("ready");
          })
          .catch(() => setStatus("unavailable"));
      }, []);

      // 写回：响应里带最新 config/reminders，直接覆盖本地 state
      const save = (patch) => {
        apiSet(patch)
          .then((d) => {
            if (d && d.config) setCfg(d.config);
            if (d && d.reminders) setReminders(d.reminders);
          })
          .catch(() => {});
      };

      const setConfigField = (field, value) => save({ config: Object.assign({}, cfg, { [field]: value }) });
      const saveReminders = (next) => save({ reminders: next });

      const addReminder = () => {
        if (!newText.trim()) return;
        saveReminders(reminders.concat([{ text: newText.trim(), dueAt: Date.now() + HOUR_MS, done: false, enabled: true }]));
        setNewText("");
      };
      const rmReminder = (i) => saveReminders(reminders.filter((_, idx) => idx !== i));
      const patchReminder = (i, p) => saveReminders(reminders.map((r, idx) => (idx === i ? Object.assign({}, r, p) : r)));

      if (status === "loading") return React.createElement("div", { style: { padding: 24 } }, "热点速递配置加载中…");
      if (status === "unavailable") return React.createElement("div", { style: { padding: 24, lineHeight: 1.9 } },
        React.createElement("h3", null, "热点速递（gap-feed）"),
        React.createElement("p", null, "读不到插件配置——自定义路由 /api/gap-feed/* 未就绪（host 侧 webServer 未挂载，或插件版本过旧）。"),
        React.createElement("p", null, "请重启 dsh web 后再试；配置文件在 ~/.dsh/settings.yaml 的 gap-feed 段。"),
      );
      if (!cfg) return React.createElement("div", { style: { padding: 24 } }, "…");

      return React.createElement("div", { style: { padding: 24, lineHeight: 1.9 } },
        React.createElement("h3", { style: { margin: "0 0 4px" } }, "热点速递"),
        React.createElement("p", { style: Object.assign({ margin: "0 0 16px" }, muted) },
          "思考超过阈值时，在对话流中插入热点/提醒消息。改动即时生效，无需重启。"),

        React.createElement("div", { style: row },
          React.createElement("label", { style: label }, "总开关"),
          React.createElement("input", { type: "checkbox", checked: !!cfg.enabled, onChange: (e) => setConfigField("enabled", e.target.checked) }),
        ),
        NumField("思考阈值（秒）", cfg.minThinkSeconds, (v) => setConfigField("minThinkSeconds", v)),
        NumField("冷却（分钟）", cfg.cooldownMinutes, (v) => setConfigField("cooldownMinutes", v)),
        NumField("每小时上限", cfg.maxPerHour, (v) => setConfigField("maxPerHour", v)),
        TextField("标题黑名单（逗号分隔）", (cfg.blacklist || []).join(","), (v) => setConfigField("blacklist", v.split(",").map((s) => s.trim()).filter(Boolean))),

        React.createElement("h4", { style: { margin: "20px 0 8px" } }, "提醒管理"),
        React.createElement("div", { style: { display: "flex", gap: 8, marginBottom: 12 } },
          React.createElement("input", {
            type: "text", value: newText, placeholder: "新提醒内容（默认 1 小时后触发）",
            style: Object.assign({ flex: 1 }, inputStyle),
            onChange: (e) => setNewText(e.target.value),
            onKeyDown: (e) => { if (e.key === "Enter") addReminder(); },
          }),
          React.createElement("button", { style: btn, onClick: addReminder }, "添加"),
        ),
        reminders.length === 0
          ? React.createElement("p", { style: muted }, "暂无提醒，可在此添加，或在对话里说「提醒我…」由 agent 代记。")
          : reminders.map((r, i) => ReminderRow(r, i, patchReminder, rmReminder)),
      );
    }

    function apply(ctx) {
      ctx.slots.inject("settings.section", () =>
        ctx.slots.register(
          {
            name: "settings.section",
            id: "gap-feed",
            order: 60,
            label: () => "热点速递",
          },
          () => React.createElement(GapFeedPanel),
        ),
      );
    }

    exports.name = "dsh-gap-feed";
    exports.inject = ["slots"];
    exports.apply = apply;
    return module.exports;
  },
});
