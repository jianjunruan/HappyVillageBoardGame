// feedback.html (全部反馈): admins see every event feedback answer in one place, grouped by event, newest first.
// Answers nobody had read yet are marked 「新」; opening this page marks them read (the bubble on the home page and
// the events page counts the unread ones). A changed answer counts as unread again.
(() => {
  const STR = {
    zh: {
      title: "全部反馈",
      back: "← 桌游目录",
      heading: "💬 全部活动反馈",
      summary: "共 {n} 份反馈 · 其中 {u} 份新的",
      allRead: "都看过了，没有新的反馈。",
      empty: "还没有人提交反馈。",
      loading: "加载中…",
      failed: "加载失败：{msg}",
      retry: "重试",
      signIn: "这个页面只有管理员能看。请先用管理员账号登录。",
      signInBtn: "👤 登录",
      notAdmin: "这个页面只有管理员能看。",
      noBackend: "这个功能还没有启用（需要设置 Supabase）。",
      f_all: "全部",
      f_new: "只看新的",
      f_text: "有文字的",
      none: "没有符合的反馈。",
      eventHead: "{title} · {date}",
      eventSum: "{n} 份 · ⭐{avg}",
      openEvent: "去活动页 →",
      isNew: "新",
      changed: "改过",
      anon: "匿名",
      likes: "最喜欢：{list}",
      again: "下次还来：{v}",
      improve: "建议：",
      likeOther: "其他：{t}",
      like_games: "玩到的游戏",
      like_people: "认识新朋友",
      like_teaching: "规则讲解",
      like_vibe: "气氛",
      like_venue: "场地",
      like_other: "其他",
      again_yes: "一定会",
      again_maybe: "可能会",
      again_no: "不太会",
    },
    en: {
      title: "All feedback",
      back: "← Games",
      heading: "💬 All event feedback",
      summary: "{n} answers · {u} new",
      allRead: "All read: no new feedback.",
      empty: "No feedback yet.",
      loading: "Loading…",
      failed: "Couldn't load: {msg}",
      retry: "Try again",
      signIn: "Only admins can see this page. Please sign in with an admin account.",
      signInBtn: "👤 Sign in",
      notAdmin: "Only admins can see this page.",
      noBackend: "This isn't switched on yet (Supabase isn't set up).",
      f_all: "All",
      f_new: "New only",
      f_text: "With comments",
      none: "Nothing matches.",
      eventHead: "{title} · {date}",
      eventSum: "{n} · ⭐{avg}",
      openEvent: "Open the event →",
      isNew: "New",
      changed: "edited",
      anon: "Anonymous",
      likes: "Liked: {list}",
      again: "Coming again: {v}",
      improve: "Could be better: ",
      likeOther: "Other: {t}",
      like_games: "The games",
      like_people: "Meeting people",
      like_teaching: "Rules teaching",
      like_vibe: "The vibe",
      like_venue: "The venue",
      like_other: "Other",
      again_yes: "Definitely",
      again_maybe: "Maybe",
      again_no: "Probably not",
    },
  };
  const lang = () => HVI18n.lang;
  const tr = (k, vars = {}) => String(STR[lang()][k] ?? STR.zh[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ava = (name) => (window.HVAvatar ? HVAvatar.tag(name) : "");
  const fmtDate = (s) => {
    const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
    return new Intl.DateTimeFormat(lang() === "zh" ? "zh-CN" : "en-GB", { year: "numeric", month: "short", day: "numeric" }).format(new Date(y, m - 1, d));
  };
  const main = $("fb-main");
  let rows = null;
  let err = null;
  let state = "loading"; // loading | signin | notadmin | ok
  let filter = "all";

  function card(r) {
    const likes = (r.likes || []).map((v) => tr("like_" + v)).join(lang() === "zh" ? "、" : ", ");
    const edited = r.updated_at && r.created_at && new Date(r.updated_at) - new Date(r.created_at) > 60000;
    return `<li class="fb-item${r.is_read ? "" : " is-new"}">
      <div class="fb-top"><span class="fb-stars" aria-label="${r.rating}/5">${"★".repeat(r.rating)}<i>${"★".repeat(5 - r.rating)}</i></span>
        ${r.is_read ? "" : `<span class="fb-new">${esc(tr("isNew"))}</span>`}
        <span class="fb-who">${r.name ? `${ava(r.name)}${esc(r.name)}` : esc(tr("anon"))}</span></div>
      ${likes ? `<p class="fb-line">${esc(tr("likes", { list: likes }))}</p>` : ""}
      ${r.like_other ? `<p class="fb-line">${esc(tr("likeOther", { t: r.like_other }))}</p>` : ""}
      ${r.again ? `<p class="fb-line">${esc(tr("again", { v: tr("again_" + r.again) }))}</p>` : ""}
      ${r.improve ? `<p class="fb-text"><b>${esc(tr("improve"))}</b>${esc(r.improve)}</p>` : ""}
      <p class="fb-date">${esc(fmtDate(r.updated_at || r.created_at))}${edited ? ` · ${esc(tr("changed"))}` : ""}</p>
    </li>`;
  }

  function render() {
    document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
    document.title = `${tr("title")} · ${HVI18n.t("siteName")}`;
    $("fb-title").textContent = tr("title");
    $("fb-back").textContent = tr("back");
    $("lang-toggle").textContent = HVI18n.t("toggle");
    $("lang-toggle").setAttribute("aria-label", HVI18n.t("toggleLabel"));
    if (!HVLoans.enabled) return void (main.innerHTML = `<p class="ev-msg is-err">${esc(tr("noBackend"))}</p>`);
    if (state === "signin")
      return void (main.innerHTML = `<p class="ev-msg">${esc(tr("signIn"))}</p><a class="btn" href="account.html?next=${encodeURIComponent("feedback.html")}">${esc(tr("signInBtn"))}</a>`);
    if (state === "notadmin") return void (main.innerHTML = `<p class="ev-msg is-err">${esc(tr("notAdmin"))}</p>`);
    if (err) return void (main.innerHTML = `<p class="ev-msg is-err">${esc(tr("failed", { msg: err.message }))}</p><button class="btn" type="button" data-retry>${esc(tr("retry"))}</button>`);
    if (!rows) return void (main.innerHTML = `<p class="ev-msg">${esc(tr("loading"))}</p>`);
    const unread = rows.filter((r) => !r.is_read).length;
    const shown = rows.filter((r) => (filter === "new" ? !r.is_read : filter === "text" ? r.improve || r.like_other : true));
    // Grouped by event, the event with the newest answer first (rows come newest first).
    const groups = [];
    const byEvent = new Map();
    for (const r of shown) {
      if (!byEvent.has(r.event_id)) {
        const g = { id: r.event_id, title: r.event_title, date: r.event_date, rows: [] };
        byEvent.set(r.event_id, g);
        groups.push(g);
      }
      byEvent.get(r.event_id).rows.push(r);
    }
    const all = (id) => rows.filter((r) => r.event_id === id);
    const avg = (rs) => (rs.reduce((a, r) => a + r.rating, 0) / rs.length).toFixed(1);
    main.innerHTML = `<div class="ev-head"><h2>${esc(tr("heading"))}</h2></div>
      ${rows.length
        ? `<p class="ev-hint">${esc(tr("summary", { n: rows.length, u: unread }))}${unread ? "" : ` · ${esc(tr("allRead"))}`}</p>
        <div class="tag-row fb-filters">${["all", "new", "text"].map((f) => `<button type="button" class="chip${filter === f ? " is-on" : ""}" data-filter="${f}">${esc(tr("f_" + f))}${f === "new" ? ` (${unread})` : ""}</button>`).join("")}</div>
        ${groups.length
          ? groups.map((g) => `<section class="fb-event">
              <div class="fb-event-head"><h3>${esc(tr("eventHead", { title: g.title, date: fmtDate(g.date) }))}</h3>
                <small>${esc(tr("eventSum", { n: all(g.id).length, avg: avg(all(g.id)) }))} · <a href="events.html?id=${g.id}">${esc(tr("openEvent"))}</a></small></div>
              <ul class="fb-list">${g.rows.map(card).join("")}</ul></section>`).join("")
          : `<p class="ev-empty">${esc(tr("none"))}</p>`}`
        : `<p class="ev-empty">${esc(tr("empty"))}</p>`}`;
  }

  async function load() {
    err = null;
    const loadedAt = new Date().toISOString();
    try {
      rows = await HVLoans.allFeedback();
    } catch (e) {
      err = e;
    }
    render();
    // Seen now: mark them read (this view keeps the 「新」 marks until it's reloaded).
    if (rows && rows.some((r) => !r.is_read)) HVLoans.markFeedbackRead(null, loadedAt).catch(() => {});
  }
  main.addEventListener("click", (e) => {
    const f = e.target.closest("[data-filter]");
    if (f) {
      filter = f.dataset.filter;
      return render();
    }
    if (e.target.closest("[data-retry]")) {
      rows = null;
      render();
      load();
    }
  });
  $("lang-toggle").addEventListener("click", () => HVI18n.toggle());
  HVI18n.onChange(render);
  render();
  if (!HVLoans.enabled) return;
  if (!HVLoans.user) {
    state = "signin";
    return render();
  }
  HVLoans.isAdmin().then(
    (yes) => {
      state = yes ? "ok" : "notadmin";
      render();
      if (yes) load();
    },
    (e) => {
      err = e;
      state = "ok";
      render();
    }
  );
})();
