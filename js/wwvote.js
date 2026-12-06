// Werewolf vote recorder (wwvote.html): records who voted for whom, without anyone's role.
// Linked from the werewolf judge's setup page and from each werewolf game's page.
//
//   • setup: number of players (6–20), and whether the sheriff's vote counts 1.5 in exile votes;
//   • each day: mark players out (tap mode 出局) and set the sheriff (tap mode 警长), then record votes:
//     a sheriff election (pick the candidates first; candidates don't vote) or an exile vote (everyone still in);
//     pick a target, tap the voters; finish with the top player (exiled / elected), a PK between the tied, or nothing;
//   • the 记录 tab lists every vote by day and copies it as text.
// Kept in this browser (localStorage); ↩︎ 撤销 undoes the last step.
(() => {
  const params = new URLSearchParams(location.search);
  const GAME_ID = (params.get("game") || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const N = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  const lang = () => (window.HVI18n && HVI18n.lang === "en" ? "en" : "zh");

  const STR = {
    zh: {
      title: "狼人杀投票记录器",
      back: "← 返回桌游",
      toggle: "EN",
      toggleLabel: "Switch to English",
      undo: "↩︎ 撤销",
      setup: "开局",
      dayN: "第{n}天",
      seat: "{n}号",
      setupTitle: "🗳️ 投票记录器",
      setupHint: "只记录谁投了谁，不需要发身份、不记录身份。适合用实体身份牌、法官只想记投票的时候。",
      players: "人数",
      weight: "放逐投票时警长算 1.5 票",
      yes: "是",
      no: "否",
      start: "开始记录",
      tabVote: "投票",
      tabLog: "记录",
      seats: "座位",
      aliveN: "存活 {n} 人",
      tapMode: "点座位：",
      modeOut: "💀 标记出局/复活",
      modeSheriff: "👮 设为警长",
      sheriffNow: "警长：{s}",
      noSheriff: "没有警长",
      newVote: "开始新投票",
      exileVote: "🗳️ 放逐投票",
      sheriffVote: "👮 警长竞选",
      pickCands: "点选上警的玩家（上警的人不投票），再开始投票。",
      candsN: "已选 {n} 人",
      startVote: "开始投票",
      cancel: "取消",
      voteHint: "先点上面的投票对象，再点投给他的玩家（再点一下取消）。",
      voteFor: "投 {s}",
      abstain: "弃票",
      abstShort: "弃",
      notVoted: "未投",
      votes: "{n}票",
      abstNot: "弃票/未投",
      restAbstain: "其余记为弃票",
      clearVotes: "清空",
      exileOk: "{s} 得票最多，出局",
      electOk: "{s} 当选警长",
      goPk: "{list} 平票，进入 PK",
      noExile: "结束，没人出局",
      noSheriffBtn: "结束，警徽流失",
      tie: "{list} 平票（各 {n} 票）",
      pkTag: "（PK）",
      sheriffWeight: "警长 {s} 的票算 1.5 票。",
      nextDay: "进入第{n}天",
      none: "无",
      logTitle: "📜 投票记录",
      noLog: "还没有投票记录。",
      copy: "📋 复制记录",
      copied: "已复制 ✓",
      copyFail: "复制失败",
      newGame: "新的一局",
      newGameAsk: "清空这一局的所有记录，重新开始？",
      lgVote: "{kind}{pk}\n{rows}{abst}",
      lgRow: "• {s} {n}票 ← {by}",
      lgAbst: "\n• 弃票/未投：{list}",
      lgNoVotes: "• 没有人投票",
      lgExiled: "→ {s} 出局",
      lgElected: "→ {s} 当选警长",
      lgPk: "→ {list} 平票，PK",
      lgNoExile: "→ 没人出局",
      lgBadgeLost: "→ 警徽流失",
      lgOut: "💀 {s} 出局",
      lgBack: "↩️ {s} 改为存活",
      lgSheriff: "👮 {s} 成为警长",
      lgSheriffOff: "👮 取消警长",
      logHead: "狼人杀投票记录（{n}人）",
      outTag: "出局",
      cand: "上警",
    },
    en: {
      title: "Werewolf Vote Recorder",
      back: "← Back to the game",
      toggle: "中文",
      toggleLabel: "切换到中文",
      undo: "↩︎ Undo",
      setup: "Setup",
      dayN: "Day {n}",
      seat: "#{n}",
      setupTitle: "🗳️ Vote recorder",
      setupHint: "Only records who voted for whom: no roles are dealt or recorded. For games with real role cards where the judge just wants the votes written down.",
      players: "Players",
      weight: "Sheriff's vote counts 1.5 in exile votes",
      yes: "Yes",
      no: "No",
      start: "Start",
      tabVote: "Votes",
      tabLog: "Record",
      seats: "Seats",
      aliveN: "{n} still in",
      tapMode: "Tap a seat to:",
      modeOut: "💀 Mark out / back in",
      modeSheriff: "👮 Make sheriff",
      sheriffNow: "Sheriff: {s}",
      noSheriff: "No sheriff",
      newVote: "New vote",
      exileVote: "🗳️ Exile vote",
      sheriffVote: "👮 Sheriff election",
      pickCands: "Tap the candidates (candidates don't vote), then start the vote.",
      candsN: "{n} picked",
      startVote: "Start the vote",
      cancel: "Cancel",
      voteHint: "Pick who the vote is for above, then tap the players voting for them (tap again to undo).",
      voteFor: "For {s}",
      abstain: "Abstain",
      abstShort: "abst.",
      notVoted: "—",
      votes: "{n} votes",
      abstNot: "Abstained / not voted",
      restAbstain: "Rest abstain",
      clearVotes: "Clear",
      exileOk: "{s} has the most votes: out",
      electOk: "{s} becomes sheriff",
      goPk: "{list} tied: PK",
      noExile: "End, nobody out",
      noSheriffBtn: "End, no sheriff",
      tie: "{list} tied ({n} votes each)",
      pkTag: " (PK)",
      sheriffWeight: "Sheriff {s}'s vote counts 1.5.",
      nextDay: "Go to day {n}",
      none: "none",
      logTitle: "📜 Vote record",
      noLog: "No votes yet.",
      copy: "📋 Copy",
      copied: "Copied ✓",
      copyFail: "Couldn't copy",
      newGame: "New game",
      newGameAsk: "Clear everything recorded in this game and start again?",
      lgVote: "{kind}{pk}\n{rows}{abst}",
      lgRow: "• {s}: {n} votes ← {by}",
      lgAbst: "\n• abstained / not voted: {list}",
      lgNoVotes: "• no votes",
      lgExiled: "→ {s} out",
      lgElected: "→ {s} sheriff",
      lgPk: "→ {list} tied, PK",
      lgNoExile: "→ nobody out",
      lgBadgeLost: "→ no sheriff",
      lgOut: "💀 {s} out",
      lgBack: "↩️ {s} back in",
      lgSheriff: "👮 {s} is sheriff",
      lgSheriffOff: "👮 no sheriff",
      logHead: "Werewolf vote record ({n} players)",
      outTag: "out",
      cand: "cand.",
    },
  };
  const tr = (k, v = {}) => (STR[lang()][k] ?? STR.zh[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => (v[x] ?? ""));
  const S_ = (s) => tr("seat", { n: s });
  const sortN = (a) => a.map(N).sort((x, y) => x - y);
  const list = (a) => (a && a.length ? sortN(a).map(S_).join(lang() === "zh" ? "、" : ", ") : tr("none"));

  // ---------- state ----------
  const KEY = "hv-ww-votes", UKEY = "hv-ww-votes-undo";
  const load = (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  };
  const fresh = () => ({ phase: "setup", n: 12, weight: true, day: 1, out: [], sheriff: null, log: [], vote: null, cands: null });
  let S = load(KEY, null);
  if (!S || typeof S !== "object" || !Array.isArray(S.out) || !Array.isArray(S.log)) S = fresh();
  let undoStack = load(UKEY, []);
  if (!Array.isArray(undoStack)) undoStack = [];
  const ui = { tab: "vote", mode: "out", tgt: undefined };
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(S));
      localStorage.setItem(UKEY, JSON.stringify(undoStack.slice(-40)));
    } catch {}
  }
  function act(fn) {
    undoStack.push(JSON.stringify(S));
    if (undoStack.length > 40) undoStack.shift();
    fn();
    save();
    render();
  }
  function undo() {
    if (!undoStack.length) return;
    S = JSON.parse(undoStack.pop());
    ui.tgt = undefined;
    save();
    render();
  }
  const seats = () => Array.from({ length: S.n }, (_, i) => i + 1);
  const isIn = (s) => !S.out.includes(s);
  const alive = () => seats().filter(isIn);
  const liveSheriff = () => (S.sheriff && isIn(S.sheriff) ? S.sheriff : null);
  const L = (e, v = {}) => S.log.push({ d: S.day, e, v });

  // ---------- votes ----------
  function tallyOf(v) {
    const sh = v.kind === "exile" && S.weight ? v.sheriff : null;
    const weight = (x) => (sh && N(x) === N(sh) ? 1.5 : 1);
    const t = {};
    v.cands.forEach((c) => (t[c] = { score: 0, by: [] }));
    const abst = [];
    v.voters.forEach((x) => {
      const b = v.ballots[x];
      if (b && t[b]) {
        t[b].score += weight(x);
        t[b].by.push(x);
      } else abst.push(x);
    });
    const max = Math.max(0, ...Object.values(t).map((o) => o.score));
    const lead = max > 0 ? v.cands.filter((c) => t[c].score === max) : [];
    return { t, abst, max, lead, weight };
  }
  const newVote = (kind, cands, voters, pk = 0) => ({ kind, cands: sortN(cands), voters: sortN(voters), ballots: {}, pk, sheriff: liveSheriff() });
  function finish(action) {
    act(() => {
      const v = S.vote, { t, abst, lead } = tallyOf(v);
      const rows = v.cands.filter((c) => t[c].score > 0).map((c) => ({ c, score: t[c].score, by: t[c].by.slice() }));
      let res;
      if (action === "pk") res = { pk: lead };
      else if (action === "ok") res = { s: lead[0] };
      else res = {};
      L("vote", { kind: v.kind, pk: v.pk, rows, abst, sheriff: v.kind === "exile" && S.weight ? v.sheriff : null, res });
      S.vote = null;
      if (action === "pk") {
        const voters = v.kind === "sheriff" ? v.voters : alive().filter((x) => !lead.includes(x));
        S.vote = newVote(v.kind, lead, voters, v.pk + 1);
      } else if (action === "ok") {
        if (v.kind === "exile") S.out.includes(lead[0]) || S.out.push(lead[0]);
        else S.sheriff = lead[0];
      }
      ui.tgt = undefined;
    });
  }

  // ---------- drawing ----------
  const B = (cls, a, label, { dis = false, args = "" } = {}) =>
    `<button type="button" class="ww-b ${cls}" data-act="${a}"${args !== "" ? ` data-args="${esc(args)}"` : ""}${dis ? " disabled" : ""}>${esc(label)}</button>`;
  const chip = (on, a, label, args = "") => `<button type="button" class="ww-chip ${on ? "on" : ""}" data-act="${a}"${args !== "" ? ` data-args="${esc(args)}"` : ""}>${esc(label)}</button>`;
  function grid({ pick = [], filter = () => true, onTap = null, sub = null } = {}) {
    return `<div class="ww-grid">${seats()
      .map((s) => {
        const ok = filter(s);
        const tags = (liveSheriff() === s ? "👮" : "");
        return `<button type="button" class="ww-seat ${isIn(s) ? "" : "dead"} ${pick.includes(s) ? "sel" : ""} ${ok ? "" : "dim"}" ${onTap && ok ? `data-tap="${onTap}" data-seat="${s}"` : "disabled"}>
          <span class="tags">${tags}</span><span class="no">${s}</span><span class="rl">${esc(sub ? sub(s) : isIn(s) ? "" : tr("outTag"))}</span></button>`;
      })
      .join("")}</div>`;
  }
  function render() {
    document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
    document.title = `${tr("title")} · ${lang() === "zh" ? "欢乐小镇桌游" : "Happy Village Board Games"}`;
    $("wv-title").textContent = tr("title");
    $("wv-back").textContent = tr("back");
    $("lang-toggle").textContent = tr("toggle");
    $("lang-toggle").setAttribute("aria-label", tr("toggleLabel"));
    $("wv-phase").textContent = S.phase === "setup" ? tr("setup") : "☀️ " + tr("dayN", { n: S.day });
    $("wv-phase").className = "ww-phase" + (S.phase === "setup" ? "" : " day");
    $("wv-undo").textContent = tr("undo");
    $("wv-undo").disabled = !undoStack.length;
    let h = "";
    if (S.phase === "setup") h = setupHtml();
    else {
      h = `<div class="ww-tabs">${["vote", "log"].map((k) => `<button type="button" data-tab="${k}" class="${ui.tab === k ? "on" : ""}">${esc(tr(k === "vote" ? "tabVote" : "tabLog"))}</button>`).join("")}</div>`;
      h += ui.tab === "log" ? logHtml() : mainHtml();
    }
    $("app").innerHTML = h;
  }
  function setupHtml() {
    const ns = Array.from({ length: 15 }, (_, i) => i + 6);
    return `<div class="ww-card"><h2>${esc(tr("setupTitle"))}</h2><p class="hint">${esc(tr("setupHint"))}</p>
      <p class="hint" style="margin-bottom:6px">${esc(tr("players"))}</p>
      <div class="ww-palette">${ns.map((k) => chip(S.n === k, "setN", String(k), String(k))).join("")}</div>
      <div class="ww-row">${esc(tr("weight"))}<span>${chip(S.weight, "setW", tr("yes"), "1")}${chip(!S.weight, "setW", tr("no"), "0")}</span></div>
      <div class="ww-btns">${B("green", "start", tr("start"))}</div></div>`;
  }
  function mainHtml() {
    let h = "";
    if (S.vote) h += voteHtml();
    else if (S.cands) {
      h += `<div class="ww-card"><h2>${esc(tr("sheriffVote"))}</h2><p class="hint">${esc(tr("pickCands"))} ${esc(tr("candsN", { n: S.cands.length }))}</p>
        ${grid({ pick: S.cands, filter: isIn, onTap: "cand" })}
        <div class="ww-btns">${B("sec", "cancelCands", tr("cancel"))}${B("gold", "startElect", tr("startVote"), { dis: !S.cands.length || S.cands.length >= alive().length })}</div></div>`;
    } else {
      h += `<div class="ww-card"><h2>${esc(tr("newVote"))}</h2>
        <div class="ww-btns">${B("red", "startExile", tr("exileVote"))}${B("gold", "pickCands", tr("sheriffVote"))}</div>
        <div class="ww-btns">${B("purple", "nextDay", tr("nextDay", { n: S.day + 1 }))}</div></div>`;
    }
    const sh = liveSheriff();
    h += `<div class="ww-card"><h2>${esc(tr("seats"))} <small class="hint">${esc(tr("aliveN", { n: alive().length }))} · ${esc(sh ? tr("sheriffNow", { s: S_(sh) }) : tr("noSheriff"))}</small></h2>
      ${S.vote || S.cands ? grid() : `<div class="ww-palette"><span class="hint" style="margin:0;align-self:center">${esc(tr("tapMode"))}</span>${chip(ui.mode === "out", "mode", tr("modeOut"), "out")}${chip(ui.mode === "sheriff", "mode", tr("modeSheriff"), "sheriff")}</div>${grid({ onTap: "seat", filter: (s) => ui.mode === "out" || isIn(s) })}`}
      </div>
      <div class="ww-btns">${B("sec", "newGame", tr("newGame"))}</div>`;
    return h;
  }
  function voteHtml() {
    const v = S.vote, isS = v.kind === "sheriff", { t, abst, max, lead, weight } = tallyOf(v);
    if (ui.tgt === undefined || (ui.tgt !== 0 && !v.cands.includes(ui.tgt))) ui.tgt = v.cands[0];
    const chips = v.cands.map((c) => chip(ui.tgt === c, "tgt", tr("voteFor", { s: S_(c) }), String(c))).join("") + chip(ui.tgt === 0, "tgt", tr("abstain"), "0");
    const g = grid({
      filter: (s) => v.voters.includes(s), onTap: "ballot",
      pick: v.voters.filter((x) => v.ballots[x] === ui.tgt),
      sub: (s) => (v.voters.includes(s) ? (v.ballots[s] ? "→" + v.ballots[s] : v.ballots[s] === 0 ? tr("abstShort") : tr("notVoted")) : v.cands.includes(s) && isS ? tr("cand") : isIn(s) ? "" : tr("outTag")),
    });
    const by = (c) => t[c].by.map((x) => S_(x) + (weight(x) > 1 ? "👮" : "")).join(lang() === "zh" ? "、" : ", ");
    const rows = v.cands.filter((c) => t[c].score > 0).map((c) => `<div class="ww-row"><b>${esc(S_(c))} · ${esc(tr("votes", { n: t[c].score }))}</b><span>${esc(by(c))}</span></div>`).join("") +
      `<div class="ww-row"><span>${esc(tr("abstNot"))}</span><span>${esc(list(abst))}</span></div>`;
    let btns = "";
    if (lead.length === 1) btns += B(isS ? "gold" : "red", "finish", tr(isS ? "electOk" : "exileOk", { s: S_(lead[0]) }), { args: "ok" });
    if (lead.length > 1) btns += B("purple", "finish", tr("goPk", { list: list(lead) }), { args: "pk" });
    btns += B("sec", "finish", tr(isS ? "noSheriffBtn" : "noExile"), { args: "none" });
    const sh = !isS && S.weight && v.sheriff ? " " + tr("sheriffWeight", { s: S_(v.sheriff) }) : "";
    return `<div class="ww-card"><h2>${esc(tr(isS ? "sheriffVote" : "exileVote"))}${v.pk ? esc(tr("pkTag")) : ""}</h2>
      <p class="hint">${esc(tr("voteHint") + sh)}</p>
      <div class="ww-palette">${chips}</div>${g}
      <div class="ww-btns">${B("sec", "restAbstain", tr("restAbstain"))}${B("sec", "clearVotes", tr("clearVotes"))}</div>
      <div style="margin-top:10px">${rows}</div>
      ${lead.length > 1 ? `<p class="hint">${esc(tr("tie", { list: list(lead), n: max }))}</p>` : ""}
      <div class="ww-btns">${btns}</div></div>`;
  }
  function fmt(e) {
    const v = e.v || {};
    if (e.e === "vote") {
      const sep = lang() === "zh" ? "、" : ", ";
      // one line per player voted for (the record shows it with white-space: pre-line)
      const rows = (v.rows || []).map((r) => tr("lgRow", { s: S_(r.c), n: r.score, by: (r.by || []).map((x) => S_(x) + (N(x) === N(v.sheriff) ? "👮" : "")).join(sep) })).join("\n");
      const res = v.res || {};
      const end = res.pk ? tr("lgPk", { list: list(res.pk) }) : res.s ? tr(v.kind === "sheriff" ? "lgElected" : "lgExiled", { s: S_(res.s) }) : tr(v.kind === "sheriff" ? "lgBadgeLost" : "lgNoExile");
      return tr("lgVote", { kind: tr(v.kind === "sheriff" ? "sheriffVote" : "exileVote"), pk: v.pk ? tr("pkTag") : "", rows: rows || tr("lgNoVotes"), abst: v.abst && v.abst.length ? tr("lgAbst", { list: list(v.abst) }) : "" }) + "\n" + end;
    }
    if (e.e === "out") return tr("lgOut", { s: S_(v.s) });
    if (e.e === "back") return tr("lgBack", { s: S_(v.s) });
    if (e.e === "sheriff") return v.s ? tr("lgSheriff", { s: S_(v.s) }) : tr("lgSheriffOff");
    return "";
  }
  function logHtml() {
    let h = "", last = null;
    S.log.forEach((e) => {
      if (e.d !== last) {
        h += `<div class="r">${esc(tr("dayN", { n: e.d }))}</div>`;
        last = e.d;
      }
      h += `<div class="e">${esc(fmt(e))}</div>`;
    });
    return `<div class="ww-card ww-log"><h2>${esc(tr("logTitle"))}</h2>${h || `<p class="hint">${esc(tr("noLog"))}</p>`}
      <div class="ww-btns">${B("sec", "copy", tr("copy"), { dis: !S.log.length })}</div></div>`;
  }
  function logText() {
    let out = tr("logHead", { n: S.n }), last = null;
    S.log.forEach((e) => {
      if (e.d !== last) {
        out += `\n${tr("dayN", { n: e.d })}`;
        last = e.d;
      }
      out += `\n  ${fmt(e).replace(/\n/g, "\n  ")}`;
    });
    return out;
  }

  // ---------- actions ----------
  const actions = {
    setN: (k) => {
      S.n = Math.min(20, Math.max(6, N(k)));
      save();
      render();
    },
    setW: (k) => {
      S.weight = k === "1";
      save();
      render();
    },
    start: () => act(() => {
      S.phase = "day";
      S.day = 1;
    }),
    mode: (m) => {
      ui.mode = m === "sheriff" ? "sheriff" : "out";
      render();
    },
    startExile: () => act(() => (S.vote = newVote("exile", alive(), alive()))),
    pickCands: () => act(() => (S.cands = [])),
    cancelCands: () => act(() => (S.cands = null)),
    startElect: () => act(() => {
      const c = S.cands.filter(isIn);
      S.cands = null;
      S.vote = newVote("sheriff", c, alive().filter((x) => !c.includes(x)));
    }),
    tgt: (s) => {
      ui.tgt = N(s);
      render();
    },
    restAbstain: () => act(() => S.vote.voters.forEach((x) => S.vote.ballots[x] === undefined && (S.vote.ballots[x] = 0))),
    clearVotes: () => act(() => (S.vote.ballots = {})),
    finish: (a) => finish(a === "ok" || a === "pk" ? a : "none"),
    nextDay: () => act(() => {
      S.day += 1;
    }),
    newGame: () => {
      if (!confirm(tr("newGameAsk"))) return;
      act(() => {
        const n = S.n, w = S.weight;
        S = fresh();
        S.n = n;
        S.weight = w;
      });
    },
    copy: async (_, btn) => {
      try {
        await navigator.clipboard.writeText(logText());
        btn.textContent = tr("copied");
      } catch {
        btn.textContent = tr("copyFail");
      }
    },
  };
  const taps = {
    seat: (s) => act(() => {
      if (ui.mode === "sheriff") {
        S.sheriff = S.sheriff === s ? null : s;
        L("sheriff", { s: S.sheriff });
      } else if (isIn(s)) {
        S.out.push(s);
        L("out", { s });
      } else {
        S.out = S.out.filter((x) => x !== s);
        L("back", { s });
      }
    }),
    cand: (s) => act(() => {
      const i = S.cands.indexOf(s);
      if (i >= 0) S.cands.splice(i, 1);
      else S.cands.push(s);
    }),
    ballot: (s) => act(() => {
      const v = S.vote;
      if (!v.voters.includes(s)) return;
      if (v.ballots[s] === ui.tgt) delete v.ballots[s];
      else v.ballots[s] = ui.tgt;
    }),
  };
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-tap]");
    if (t && !t.disabled && taps[t.dataset.tap]) return taps[t.dataset.tap](N(t.dataset.seat));
    const tb = e.target.closest("[data-tab]");
    if (tb) {
      ui.tab = tb.dataset.tab === "log" ? "log" : "vote";
      return render();
    }
    const b = e.target.closest("[data-act]");
    if (b && !b.disabled && actions[b.dataset.act]) actions[b.dataset.act](b.dataset.args ?? "", b);
  });

  // ---------- start ----------
  const back = GAME_ID ? `index.html#/game/${encodeURIComponent(GAME_ID)}` : "index.html";
  $("wv-back").href = back;
  $("wv-home").href = back;
  $("lang-toggle").addEventListener("click", () => HVI18n.toggle());
  $("wv-undo").addEventListener("click", undo);
  if (window.HVI18n) HVI18n.onChange(render);
  render();
})();
