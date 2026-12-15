// sop.html (活动 SOP): the board game event SOP for admins — the 8 steps from booking the venue to clearing up,
// and a checklist whose ticks are kept on this phone (localStorage), so an admin can tick through an event day.
// The original PDF is docs/event-sop.pdf. Only signed-in admins see the content.
(() => {
  const STR = {
    zh: {
      title: "活动 SOP",
      back: "← 桌游目录",
      sub: "欢乐小镇 · 周六桌游局 — 从定场地到收场，按顺序走完 8 步",
      pdf: "📄 下载 PDF 版",
      overview: "流程总览",
      before: "活动前",
      day: "活动当天",
      end: "收场",
      checklist: "✅ 检查清单",
      checkHint: "勾选只存在这台手机上，方便活动当天一项项对照。",
      progress: "已完成 {n}/{t}",
      reset: "清空勾选",
      resetAsk: "清空所有勾选？",
      signIn: "这个页面只有管理员能看。请先用管理员账号登录。",
      signInBtn: "👤 登录",
      notAdmin: "这个页面只有管理员能看。",
      loading: "加载中…",
      failed: "加载失败：{msg}",
    },
    en: {
      title: "Event SOP",
      back: "← Games",
      sub: "Happy Village · Saturday board game meetup — 8 steps, in order, from booking the venue to clearing up",
      pdf: "📄 Download the PDF",
      overview: "Overview",
      before: "Before the event",
      day: "On the day",
      end: "Wrapping up",
      checklist: "✅ Checklist",
      checkHint: "Ticks are kept on this phone only, so you can work through them on the day.",
      progress: "{n}/{t} done",
      reset: "Clear ticks",
      resetAsk: "Clear all ticks?",
      signIn: "Only admins can see this page. Please sign in with an admin account.",
      signInBtn: "👤 Sign in",
      notAdmin: "Only admins can see this page.",
      loading: "Loading…",
      failed: "Couldn't load: {msg}",
    },
  };

  // The 8 steps. Each: title, when (badge), short (overview line), colour, phase, body (list of blocks).
  // Body blocks: { ul: [...] } bullet list, { note } dashed note, { h } small heading, { tables: [...] } table chips,
  // { grid: [[rows, chips]] } "what to open" table. Text pairs are [zh, en]; **x** is bold.
  const STEPS = [
    {
      phase: "before", color: "#e5573f",
      title: ["定场地", "Book the venue"], when: ["最先做", "First"], short: ["活动前，最先确认", "Before anything else"],
      body: [{ ul: [
        ["确认活动日期和时间，先把场地定下来，再做后面的步骤。", "Settle the date and time and book the venue first; everything else comes after."],
        ["默认场地：**38 Beach Road, #03-11, South Beach Tower, Singapore 189767**", "Default venue: **38 Beach Road, #03-11, South Beach Tower, Singapore 189767**"],
      ] }],
    },
    {
      phase: "before", color: "#2aa79b",
      title: ["发布活动，在群里置顶", "Post the event and pin it"], when: ["每天 / 每 2–3 天", "Daily / every 2–3 days"],
      short: ["之后每天或每 2–3 天置顶", "Re-pin daily or every 2–3 days"],
      body: [
        { ul: [
          ["在群里发布活动信息，并**置顶**。", "Post the event in the group chat and **pin** it."],
          ["有活动期间，**尽量每天或每 2–3 天置顶一次**。", "While the event is coming up, **re-pin it every day or every 2–3 days**."],
        ] },
        { note: ["**为什么要常置顶？**只有管理员能一直看到置顶；其他人只要点开过一次，置顶就会消失。", "**Why re-pin?** Only admins keep seeing a pin; for everyone else it disappears once they've opened it."] },
      ],
    },
    {
      phase: "before", color: "#3b7dd8",
      title: ["在网页活动里开桌", "Open tables on the website"], when: ["发布活动后", "After posting"],
      short: ["发布活动后", "After posting the event"],
      body: [
        { h: ["目前优先开这三桌", "Open these three tables first"] },
        { tables: [
          { name: ["狼人杀", "Werewolf"], note: ["不设人数上限，人数栏留空", "No player limit: leave the number empty"], bg: "#fde2dd" },
          { name: ["阿瓦隆", "Avalon"], note: ["常规开桌", "Open as usual"], bg: "#dce9fb" },
          { name: ["新手推新", "Newcomer table"], note: ["需手动输入桌游名", "Type the game name in yourself"], bg: "#d9f2ec" },
        ] },
        { ul: [
          ["新手推新这桌可以不开，也可以换成你想带的桌游。", "The newcomer table is optional; you can swap it for a game you'd like to run."],
          ["想开的**桌游不在现场**（储藏室里没有），可以提前叫**豆子**带来。", "If a game you want **isn't at the venue** (not in the storeroom), ask **豆子** to bring it."],
        ] },
      ],
    },
    {
      phase: "before", color: "#8a5bd0",
      title: ["活动当天拿门禁二维码", "Get the door QR code on the day"], when: ["活动当天", "On the day"],
      short: ["活动当天", "On the day"],
      body: [{ ul: [
        ["活动当天拿到门禁二维码。", "Get the door access QR code on the day of the event."],
        ["**单独私发**给每一位来参加的人，不要直接发在群里。", "**Send it privately** to each person coming; never post it in the group."],
        ["在群里提醒大家：需要二维码的人来找你拿。", "Remind the group: anyone who needs the QR code should message you."],
      ] }],
    },
    {
      phase: "before", color: "#f0b400",
      title: ["两个群都要发", "Do it in both groups"], when: ["贯穿第 1–4 步", "Steps 1–4"],
      short: ["贯穿第 1–4 步", "Throughout steps 1–4"],
      body: [
        { h: ["第一到第四步涉及群的操作，确保在 2 个群里都做一遍：", "Everything in steps 1–4 that touches a group chat, do in both groups:"] },
        { ul: [
          ["活动发布 + 置顶（两个群都置顶，都要定期重新置顶）", "Event post + pin (pin in both groups, and re-pin both regularly)"],
          ["开桌信息", "The tables that are open"],
          ["当天“找我拿二维码”的提醒", "On the day, the \"message me for the QR code\" reminder"],
        ] },
      ],
    },
    {
      phase: "day", color: "#e5573f",
      title: ["现场准备", "Set up the venue"], when: ["开场前", "Before start"],
      short: ["当天开场前", "On the day, before start"],
      body: [{ ul: [
        ["把桌游从**储藏室**推出来。", "Wheel the games out of the **storeroom**."],
        ["准备好**杯子**。", "Put out the **cups**."],
      ] }],
    },
    {
      phase: "day", color: "#2aa79b",
      title: ["人来了，接待和开局", "Welcome people and start games"], when: ["人到之后", "As people arrive"],
      short: ["当天，人到之后", "On the day, as people arrive"],
      body: [
        { h: ["老玩家", "Regulars"] },
        { ul: [
          ["问他们想玩什么，或者看他们报名了哪一桌。人够就直接开。", "Ask what they want to play, or check which table they signed up for. Start as soon as there are enough people."],
          ["老玩家可以不太管，偶尔过去打个招呼、关心一下。", "Regulars mostly look after themselves; drop by now and then to say hi."],
        ] },
        { h: ["人不够时按人数开", "Not enough people? Open by headcount"] },
        { grid: [
          [["人不够报名的那桌", "Too few for the table they signed up for"], [["点毛线", "Dot Yarn"], ["聚会类桌游", "A party game"]]],
          [["人多", "Lots of people"], [["帮派", "Gangs"], ["风声", "The Message"]]],
          [["人少", "Only a few"], [["宝石", "Splendor"]]],
        ] },
        { h: ["新人", "Newcomers"] },
        { ul: [
          ["新人多照顾一下：带他们入座、讲规则、陪玩一两局。", "Look after newcomers: seat them, teach the rules, play a game or two with them."],
          ["照顾新人的同时，**不能忽略现有客户**，也要留意他们的状态。", "While you do, **don't neglect everyone else**: keep an eye on how they're doing."],
        ] },
      ],
    },
    {
      phase: "end", color: "#3b7dd8",
      title: ["留人到最后，收拾垃圾", "Someone stays to the end; clear up"], when: ["结束时", "At the end"],
      short: ["活动结束时", "When it ends"],
      body: [{ ul: [
        ["**一定要留人待到最后**，不能所有自己人都提前走。", "**Someone from the team must stay to the very end**; we can't all leave early."],
        ["活动结束后把垃圾收拾干净。", "Clear away all the rubbish after the event."],
      ] }],
    },
  ];
  // Overview card names (shorter than the step titles).
  const OVERVIEW = [["定场地", "Venue"], ["发布 + 置顶", "Post + pin"], ["网页开桌", "Open tables"], ["发门禁二维码", "Door QR code"],
    ["两个群都发", "Both groups"], ["推桌游、备杯子", "Games + cups"], ["接待 + 开局", "Welcome + start"], ["留人 + 收垃圾", "Stay + clear up"]];

  const CHECKS = [
    { h: ["活动前", "Before"], items: [
      ["场地已确认", "Venue booked"],
      ["活动已在群 1 发布并置顶", "Event posted and pinned in group 1"],
      ["活动已在群 2 发布并置顶", "Event posted and pinned in group 2"],
      ["定期重新置顶（每天或每 2–3 天，两个群）", "Re-pinned regularly (daily or every 2–3 days, both groups)"],
    ] },
    { h: ["开桌", "Tables"], items: [
      ["网页已开桌：狼人杀（人数留空）", "Website table open: Werewolf (no player number)"],
      ["网页已开桌：阿瓦隆", "Website table open: Avalon"],
      ["网页已开桌：新手推新 / 自选桌游（已手动输入桌游名）", "Website table open: newcomer / your own game (name typed in)"],
      ["桌游不在现场？已叫豆子带来", "Game not at the venue? Asked 豆子 to bring it"],
    ] },
    { h: ["活动当天", "On the day"], items: [
      ["已拿门禁二维码，并逐一私发", "Got the door QR code and sent it privately to each person"],
      ["两个群都已提醒“找我拿二维码”", "Both groups reminded to \"message me for the QR code\""],
      ["桌游已从储藏室推出", "Games wheeled out of the storeroom"],
      ["杯子已备好", "Cups out"],
    ] },
    { h: ["现场", "At the venue"], items: [
      ["老玩家已问想玩什么，人够的桌已开", "Asked regulars what they want; full tables started"],
      ["人不够的已按人数改开其他桌游", "Short tables switched to a game that fits the headcount"],
      ["新人已有人带，现有客户也照顾到", "Newcomers have someone with them; everyone else looked after too"],
    ] },
    { h: ["收场", "Wrapping up"], items: [
      ["已确定谁留到最后", "Decided who stays to the end"],
      ["垃圾已收拾干净", "Rubbish cleared"],
    ] },
  ];
  const TOTAL = CHECKS.reduce((n, g) => n + g.items.length, 0);
  const KEY = "hv-sop-checks";

  const $ = (id) => document.getElementById(id);
  const main = $("sop-main");
  const lang = () => HVI18n.lang;
  const L = (pair) => pair[lang() === "zh" ? 0 : 1];
  const tr = (k, v = {}) => String(STR[lang()][k] ?? STR.zh[k]).replace(/\{(\w+)\}/g, (_, x) => v[x] ?? "");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  let state = "loading";
  let err = null;
  const loadChecks = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {
      return {};
    }
  };
  let checks = loadChecks();

  function blockHtml(b) {
    if (b.ul) return `<ul class="sop-ul">${b.ul.map((x) => `<li>${rich(L(x))}</li>`).join("")}</ul>`;
    if (b.note) return `<p class="sop-note">${rich(L(b.note))}</p>`;
    if (b.h) return `<h4 class="sop-h">${rich(L(b.h))}</h4>`;
    if (b.tables)
      return `<div class="sop-tables">${b.tables
        .map((t) => `<div class="sop-table" style="background:${t.bg}"><b>${esc(L(t.name))}</b><small>${esc(L(t.note))}</small></div>`)
        .join("")}</div>`;
    if (b.grid)
      return `<div class="sop-grid">${b.grid
        .map(([who, games]) => `<div class="sop-grid-who">${esc(L(who))}</div><div class="sop-grid-games">${games.map((g) => `<span class="sop-chip">${esc(L(g))}</span>`).join("")}</div>`)
        .join("")}</div>`;
    return "";
  }
  const stepHtml = (s, i) => `
    <section class="sop-step" id="sop-step-${i + 1}">
      <header style="background:${s.color}"><span class="sop-num">${i + 1}</span><h3>${esc(L(s.title))}</h3><span class="sop-when">${esc(L(s.when))}</span></header>
      <div class="sop-body">${s.body.map(blockHtml).join("")}</div>
    </section>`;

  function checklistHtml() {
    const done = Object.values(checks).filter(Boolean).length;
    let k = 0;
    return `
      <section class="sop-checks">
        <div class="sop-checks-top"><h2>${esc(tr("checklist"))}</h2><span class="sop-progress">${esc(tr("progress", { n: done, t: TOTAL }))}</span></div>
        <p class="hint">${esc(tr("checkHint"))}</p>
        ${CHECKS.map(
          (g) => `<h4 class="sop-h">${esc(L(g.h))}</h4><ul class="sop-checklist">${g.items
            .map((it) => {
              const id = "c" + k++;
              return `<li><label><input type="checkbox" data-check="${id}" ${checks[id] ? "checked" : ""}><span>${esc(L(it))}</span></label></li>`;
            })
            .join("")}</ul>`
        ).join("")}
        ${done ? `<button class="btn ghost sop-reset" type="button" data-reset>${esc(tr("reset"))}</button>` : ""}
      </section>`;
  }

  function render() {
    document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
    document.title = `${tr("title")} · ${HVI18n.t("siteName")}`;
    $("sop-title").textContent = tr("title");
    $("sop-back").textContent = tr("back");
    $("lang-toggle").textContent = HVI18n.t("toggle");
    $("lang-toggle").setAttribute("aria-label", HVI18n.t("toggleLabel"));
    if (state === "signin")
      return void (main.innerHTML = `<p class="ev-msg">${esc(tr("signIn"))}</p><a class="btn" href="account.html?next=${encodeURIComponent("sop.html")}">${esc(tr("signInBtn"))}</a>`);
    if (state === "notadmin") return void (main.innerHTML = `<p class="ev-msg is-err">${esc(tr("notAdmin"))}</p>`);
    if (err) return void (main.innerHTML = `<p class="ev-msg is-err">${esc(tr("failed", { msg: err.message }))}</p>`);
    if (state === "loading") return void (main.innerHTML = `<p class="ev-msg">${esc(tr("loading"))}</p>`);
    const phase = (p, label) => `<h2 class="sop-phase">◆ ${esc(label)}</h2>${STEPS.map((s, i) => (s.phase === p ? stepHtml(s, i) : "")).join("")}`;
    main.innerHTML = `
      <p class="sop-sub">${esc(tr("sub"))}</p>
      <a class="btn ghost sop-pdf" href="docs/event-sop.pdf" target="_blank" rel="noopener">${esc(tr("pdf"))}</a>
      <h2 class="sop-phase">◆ ${esc(tr("overview"))}</h2>
      <ol class="sop-overview">${STEPS.map(
        (s, i) => `<li><a href="#sop-step-${i + 1}"><span class="sop-num">${i + 1}</span><b>${esc(L(OVERVIEW[i]))}</b><small>${esc(L(s.short))}</small></a></li>`
      ).join("")}</ol>
      ${phase("before", tr("before"))}
      ${phase("day", tr("day"))}
      ${phase("end", tr("end"))}
      ${checklistHtml()}`;
  }

  main.addEventListener("change", (e) => {
    const c = e.target.closest("[data-check]");
    if (!c) return;
    checks[c.dataset.check] = c.checked;
    try {
      localStorage.setItem(KEY, JSON.stringify(checks));
    } catch {}
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  });
  main.addEventListener("click", (e) => {
    if (!e.target.closest("[data-reset]") || !confirm(tr("resetAsk"))) return;
    checks = {};
    try {
      localStorage.removeItem(KEY);
    } catch {}
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  });
  $("lang-toggle").addEventListener("click", () => HVI18n.toggle());
  HVI18n.onChange(render);
  render();
  if (!HVLoans.enabled || !HVLoans.user) {
    state = "signin";
    return render();
  }
  HVLoans.isAdmin().then(
    (yes) => {
      state = yes ? "ok" : "notadmin";
      render();
    },
    (e) => {
      err = e;
      render();
    }
  );
})();
