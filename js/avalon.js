// Avalon judge (avalon.html), linked from 抵抗组织：阿瓦隆 ("judge" in data/games.json).
//
// One phone is passed around the table. The boards and rules are the same as the Avalon rooms (avalon-room.html):
//   • setup: a preset board (2人测试, 5–12 人, 9人混子, 10人奥伯伦 / 兰斯, 12人兰斯 / 混子) or custom roles (梅林 + 刺客,
//     派西维尔, 莫甘娜, 莫德雷德, 奥伯伦, 混子, 兰斯洛特), switches for 湖中仙女, 石中剑, 明票 and 随机队长, the 强制通过规则
//     (单轮3/5次, 全局5/7次), optional names, and how quest cards are played (on this phone, or real cards + fail count);
//   • roles: dealt at random; each player takes the phone and sees their own role and what it knows (the 混子 picks
//     whom to follow there), so no role cards or night phase are needed (a night script is there for real cards);
//   • quests: the leader picks the team, votes are recorded (once the rejection limit is reached the next team goes
//     without a vote), Excalibur is handed out and may flip one card, the team plays success / fail, Lancelot's
//     loyalty cards are turned from quest 3, the Lady of the Lake after quests 2–4, and when good wins 3 quests the
//     Assassin tries to name Merlin. Everything goes into the log; roles are only shown once the game is over.
// The game is kept in this browser (localStorage) so a reload doesn't lose it; ↩︎ 撤销 undoes the last step.
(() => {
  const params = new URLSearchParams(location.search);
  const GAME_ID = (params.get("game") || "avalon").toLowerCase().replace(/[^a-z0-9-]/g, "");
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const lang = () => (window.HVI18n && HVI18n.lang === "en" ? "en" : "zh");

  // ---------- rules ----------
  // The same boards and rules as the Avalon rooms (avalon-room.html / avalon_room_* in supabase/schema.sql).
  // 11–12 players (民间扩展): 7 good + 4 / 5 evil, quests 3-4-5-6-6. 2 players: a test board, 1 good + 1 evil.
  const EVIL_COUNT = { 2: 1, 5: 2, 6: 2, 7: 3, 8: 3, 9: 3, 10: 4, 11: 4, 12: 5 };
  const TEAM = {
    2: [1, 2, 1, 2, 2],
    5: [2, 3, 2, 3, 3],
    6: [2, 3, 4, 3, 4],
    7: [2, 3, 3, 4, 4],
    8: [3, 4, 4, 5, 5],
    9: [3, 4, 4, 5, 5],
    10: [3, 4, 4, 5, 5],
    11: [3, 4, 5, 6, 6],
    12: [3, 4, 5, 6, 6],
  };
  // The 4th quest needs two fail cards with 7 or more players.
  const failsNeeded = (n, q) => (q === 3 && n >= 7 ? 2 : 1);
  const ROLES = {
    merlin: { team: "good", icon: "🧙", zh: "梅林", en: "Merlin" },
    percival: { team: "good", icon: "🛡️", zh: "派西维尔", en: "Percival" },
    loyal: { team: "good", icon: "⚔️", zh: "亚瑟的忠臣", en: "Loyal Servant of Arthur" },
    assassin: { team: "evil", icon: "🗡️", zh: "刺客", en: "Assassin" },
    morgana: { team: "evil", icon: "🔮", zh: "莫甘娜", en: "Morgana" },
    mordred: { team: "evil", icon: "👑", zh: "莫德雷德", en: "Mordred" },
    oberon: { team: "evil", icon: "🌑", zh: "奥伯伦", en: "Oberon" },
    minion: { team: "evil", icon: "😈", zh: "莫德雷德的爪牙", en: "Minion of Mordred" },
    hunzi: { team: "good", icon: "🃏", zh: "混子", en: "Drifter" },
    lancelot_good: { team: "good", icon: "⚜️", zh: "兰斯洛特（好）", en: "Lancelot (good)" },
    lancelot_evil: { team: "evil", icon: "⚜️", zh: "兰斯洛特（坏）", en: "Lancelot (evil)" },
    lancelot: { team: "good", icon: "⚜️", zh: "兰斯洛特（好坏各一）", en: "Lancelot (one each side)" }, // a setting, not a role
  };
  const OPTIONAL = ["merlin", "percival", "morgana", "mordred", "oberon", "hunzi", "lancelot"]; // 刺客 comes with 梅林
  // The roles a set of choices gives: 梅林 brings 刺客, 兰斯洛特 is one on each side.
  const expand = (roles) => OPTIONAL.filter((r) => roles.includes(r)).flatMap((r) => (r === "lancelot" ? ["lancelot_good", "lancelot_evil"] : r === "merlin" ? ["merlin", "assassin"] : [r]));
  // 预设配置: one tap sets the player count and the roles (other seats are 忠臣 / 爪牙). 自定义: pick them yourself.
  const MPM = ["merlin", "percival", "morgana"];
  const PRESETS = [
    { id: "t2", size: 2, roles: ["merlin"], tag: "test" },
    { id: "p5", size: 5, roles: MPM },
    { id: "p6", size: 6, roles: MPM },
    { id: "p7", size: 7, roles: [...MPM, "oberon"] },
    { id: "p8", size: 8, roles: MPM },
    { id: "p9", size: 9, roles: [...MPM, "mordred"] },
    { id: "p9h", size: 9, roles: [...MPM, "mordred", "hunzi"], tag: "hunzi" },
    { id: "p10o", size: 10, roles: [...MPM, "mordred", "oberon"], tag: "oberon" },
    { id: "p10l", size: 10, roles: [...MPM, "mordred", "lancelot"], tag: "lancelot" },
    { id: "p11", size: 11, roles: [...MPM, "mordred", "oberon"] },
    { id: "p12l", size: 12, roles: [...MPM, "mordred", "oberon", "lancelot"], tag: "lancelot" },
    { id: "p12h", size: 12, roles: [...MPM, "mordred", "oberon", "hunzi"], tag: "hunzi" },
  ];
  // 强制通过规则: after this many rejections (in this quest / in the whole game) the next team goes without a vote.
  const FORCE = ["round3", "round5", "game5", "game7"];
  const FORCE_LIMIT = { round3: 2, round5: 4, game5: 4, game7: 6 };

  // ---------- text ----------
  const STR = {
    zh: {
      title: "阿瓦隆法官",
      roomTitle: "各用各的手机？",
      roomHint: "开一个房间，每人用自己的账号在自己手机上加入：自动发身份，组队、投票、出任务牌都在自己手机上，不用传手机。",
      roomOpen: "去开房 →",
      back: "← 返回桌游",
      toggle: "EN",
      toggleLabel: "Switch to English",
      undo: "↩︎ 撤销",
      seat: "{n}号",
      phSetup: "配置中",
      phReveal: "查看身份",
      phQuest: "第{n}个任务",
      phAssassin: "刺杀梅林",
      phOver: "已结束",
      tabGame: "流程",
      tabLog: "记录",
      tabRules: "规则",
      // setup
      setupTitle: "开局设置",
      players: "人数",
      sides: "正义方 {g} 人 · 邪恶方 {e} 人",
      roles: "特殊身份（点选加入，再点移除）",
      rolesHint: "选了梅林就会有刺客。其余位置是亚瑟的忠臣（正义方）和莫德雷德的爪牙（邪恶方）。",
      tooManyGood: "正义方的特殊身份太多了（最多 {n} 个）。",
      tooManyEvil: "邪恶方的特殊身份太多了（最多 {n} 个，含刺客）。",
      morganaNoPercival: "提示：有莫甘娜但没有派西维尔时，莫甘娜没有作用。",
      lady: "湖中仙女",
      ladyHint: "第 2、3、4 个任务结束后，持有者可以查看一名玩家的阵营，然后把湖中仙女交给他（不能查看拿过的人）。一般 7 人以上使用。",
      ladyOn: "使用",
      ladyOff: "不用",
      mission: "任务投票方式",
      missionPhone: "📱 用这台手机暗投",
      missionCards: "🃏 实体卡牌，法官输入失败张数",
      names: "玩家名字（可不填）",
      deal: "🎲 随机发身份",
      // reveal
      revealTitle: "传手机看身份",
      revealHint: "按座位把手机依次交给每位玩家，点自己的座位查看身份，看完点「看完了」再交给下一位。别人看的时候请不要偷看。",
      viewed: "已看",
      notViewed: "未看",
      startGame: "▶️ 开始第一个任务",
      startNotAll: "还有 {n} 人没看身份，确定开始吗？",
      notAllSeen: "还有 {n} 人没看身份。",
      cancel: "取消",
      script: "🌙 夜晚口令（用实体身份卡时）",
      handTo: "请把手机交给 {s}",
      handHint: "其他人请不要看屏幕。",
      iAm: "我是 {s}，查看身份",
      youAre: "你是",
      sideGood: "正义方",
      sideEvil: "邪恶方",
      seeEvil: "这些人是坏人（莫德雷德除外）：{list}",
      seeEvilNone: "你看不到任何坏人。",
      seeMerlin: "梅林是：{list}",
      seeMerlins: "这两个人之一是梅林，另一个是莫甘娜：{list}",
      seeTeam: "你的同伴（坏人）：{list}",
      seeTeamOberon: "另外还有一个坏人（奥伯伦），你不知道是谁。",
      seeNothing: "你不知道其他人的身份。",
      oberonAlone: "你是坏人，但你不知道其他坏人是谁，他们也不知道你。",
      doneHide: "看完了，交给下一位",
      // abilities
      ab_merlin: "知道除莫德雷德以外的所有坏人。不要暴露自己：正义方赢下 3 个任务后，刺客刺中你，邪恶方就反败为胜。",
      ab_percival: "知道谁是梅林（有莫甘娜时会看到两个人，分不清哪个是真梅林）。保护梅林。",
      ab_loyal: "没有特殊能力，靠推理和投票帮正义方完成任务。",
      ab_assassin: "和同伴一起破坏任务。正义方赢下 3 个任务后，由你刺杀一人，刺中梅林则邪恶方获胜。",
      ab_morgana: "在派西维尔眼里你看起来也像梅林，去迷惑他。",
      ab_mordred: "梅林看不到你是坏人。",
      ab_oberon: "你不认识其他坏人，他们也不认识你；梅林能看到你。",
      ab_minion: "没有特殊能力，和其他坏人互相认识，暗中破坏任务。",
      // quests
      questTrack: "任务",
      rejectTrack: "否决",
      leader: "队长",
      needTwo: "需要 2 张失败",
      pickTeam: "队长 {s} 选 {k} 人组队",
      pickHint: "点座位选人（已选 {m}/{k}）。",
      submitTeam: "提交队伍，开始投票",
      voteTitle: "全员投票：同意这支队伍吗？",
      voteHint: "点每个座位记录他的票：✓ 同意 → ✗ 反对 → 未投。",
      allYes: "全部同意",
      allNo: "全部反对",
      countVotes: "统计结果",
      teamIs: "队伍：{list}",
      votePass: "✓ 通过（{y} 同意 / {n} 反对），开始任务",
      voteFail: "✗ 否决（{y} 同意 / {n} 反对），队长交给下一位",
      missionTitle: "执行任务：{list}",
      missionCardsHint: "任务成员暗中出卡，法官洗混后数一下有几张失败：",
      failCount: "{n} 张失败",
      confirmFails: "确认结果",
      mHand: "请把手机交给任务成员 {s}",
      mHandHint: "{i}/{k} · 其他人请不要看屏幕。",
      mIAm: "我是 {s}，出任务卡",
      mChoose: "{s}，请选择任务卡",
      mSuccess: "✅ 成功",
      mFail: "❌ 失败",
      mGoodOnly: "正义方只能出成功。",
      mDone: "已记录，请把手机交还给法官或下一位成员。",
      mNext: "好的",
      mAllIn: "所有任务卡都已收齐",
      mReveal: "🃏 公布任务结果",
      questOk: "任务成功",
      questBad: "任务失败",
      cardsShown: "{s} 张成功 · {f} 张失败",
      continue: "继续",
      // lady
      ladyTitle: "🌊 湖中仙女",
      ladyPick: "持有者 {s} 选择要查看的玩家：",
      ladyHand: "请把手机交给湖中仙女持有者 {s}",
      ladyIAm: "我是 {s}，查看结果",
      ladyResult: "{t} 是",
      ladyDone: "看完了，把湖中仙女交给 {t}",
      ladyHolder: "湖中仙女在 {s} 手里",
      // assassin
      assTitle: "🗡️ 刺杀梅林",
      assHint: "正义方完成了 3 个任务！坏人可以讨论，然后由刺客 {s} 指出谁是梅林。",
      assHintNoName: "正义方完成了 3 个任务！坏人可以讨论，然后由刺客指出谁是梅林。",
      assConfirm: "刺杀 {s}",
      // over
      winGood: "🛡️ 正义方获胜",
      winEvil: "😈 邪恶方获胜",
      rsn3ok: "正义方完成了 3 个任务。",
      rsn3okAss: "刺客刺杀了 {s}，没有刺中梅林。",
      rsnAssHit: "刺客刺中了梅林（{s}）。",
      rsn3bad: "3 个任务失败。",
      rsn5rej: "连续 5 次组队被否决。",
      allRoles: "所有人的身份",
      again: "🔁 再来一局（同样设置）",
      toSetup: "⚙️ 改设置",
      toScore: "🧮 去记录结果",
      newGame: "重新开始",
      newGameConfirm: "放弃这一局，回到设置？",
      // log
      logEmpty: "还没有记录。",
      lgDeal: "发身份：{n} 人，特殊身份：{roles}",
      lgLeader: "第一位队长：{s}",
      lgTeam: "第{q}个任务 · 队长 {l} 提名：{list}",
      lgVote: "投票{res}：同意 {yes}；反对 {no}",
      lgVoteOk: "通过",
      lgVoteNo: "否决",
      lgQuest: "第{q}个任务{res}（{f} 张失败）",
      lgOk: "成功",
      lgBad: "失败",
      lgLady: "{h} 用湖中仙女查看了 {t}",
      lgAss: "刺客刺杀 {s}",
      lgOver: "结束：{w}",
      none: "无",
      // boards and switches (the same as the Avalon rooms)
      boards: "预设配置（点一个就按人数配好角色）",
      sizeOf: "{n}人",
      tag_test: "测试",
      tag_hunzi: "混子",
      tag_oberon: "奥伯伦",
      tag_lancelot: "兰斯",
      custom: "自定义",
      boardRoles: "这个预设：{list}，其余是忠臣 / 爪牙",
      big12: "11–12 人是民间扩展：7 好人，4 / 5 坏人；任务人数 3-4-5-6-6，第 4 个任务要 2 张失败。",
      test2: "2人测试：1 好 1 坏，任务人数 1-2-1-2-2，只用来试流程。",
      sw_lady: "湖中仙女",
      swSub_lady: "第 2、3、4 个任务后，持有者查验一名玩家的阵营",
      sw_excal: "石中剑（王者之剑）",
      swSub_excal: "车队出发前由队长交给一名其他队员，可以翻转一张任务牌",
      sw_openVotes: "开启明票",
      swSub_openVotes: "记录里写出每个人投了什么；关掉只记票数",
      sw_randomLeader: "随机队长",
      swSub_randomLeader: "关掉时 1号 先当队长",
      forceRule: "强制通过规则",
      force_round3: "单轮3次",
      force_round5: "单轮5次",
      force_game5: "全局5次",
      force_game7: "全局7次",
      forceHint_round3: "同一个任务连续否决 2 次，第 3 车不用投票直接出发。",
      forceHint_round5: "同一个任务连续否决 4 次，第 5 车不用投票直接出发。",
      forceHint_game5: "整局累计否决 4 次，下一车不用投票直接出发（之后重新累计）。",
      forceHint_game7: "整局累计否决 6 次，下一车不用投票直接出发（之后重新累计）。",
      forceMark_round3: "第 3 次直接发车",
      forceMark_round5: "第 5 次直接发车",
      forceMark_game5: "全局第 5 次直接发车",
      forceMark_game7: "全局第 7 次直接发车",
      rejectTrackGame: "全局否决",
      pickTeamForce: "🚀 直接发车：队长 {s} 选 {k} 人直接出发，不用投票",
      submitForce: "🚀 直接出发做任务",
      lgForce: "🚀 直接发车（否决次数到了上限，这一车不投票）",
      lgVoteHidden: "投票{res}：同意 {y} 票；反对 {n} 票（不公开谁投了什么）",
      // 混子
      ab_hunzi: "开局选一个人跟他混：你不知道他的身份，他的阵营就是你的阵营，他赢你就赢。",
      hunziPick: "🃏 点一个人，选你要跟谁混（不能选自己），选好再点「看完了」。",
      hunziKnow: "🃏 你跟着 {s} 混：他的阵营就是你的阵营。做任务时你可以出失败，如果他是好人，你的失败会算成成功。",
      hunziNeed: "混子还没选跟谁混：请让混子再看一次身份并选人。",
      hunziCard: "你是混子：可以出失败；如果你跟的人是好人，会算成成功。",
      follows: "跟 {s} 混",
      hunziSide: "阵营跟着你选的人走",
      nowSide: "最后算{t}",
      // 兰斯洛特
      ab_lancelot_good: "从第 3 个任务起，每个任务开始前翻一张转换牌；翻到换边，你和坏兰斯洛特交换阵营。",
      ab_lancelot_evil: "从第 3 个任务起，每个任务开始前翻一张转换牌；翻到换边，你和好兰斯洛特交换阵营。你不和其他坏人互认，梅林能看到你。",
      lanceKnow: "⚜️ 从第 3 个任务起，每个任务开始前翻一张转换牌（7 张里有 2 张「换边」）；翻到换边，两个兰斯洛特交换阵营。",
      lanceKnowEvil: "⚜️ 坏兰斯洛特不和其他坏人互认。",
      seeTeamLance: "另外还有坏兰斯洛特，你不知道是谁。",
      lanceTrack: "转换牌",
      lanceQ: "第 {q} 个任务前",
      lanceLeft: "⚜️ 转换牌剩 {k} 张（换边 {s} 张） · 已换边 {w} 次",
      lanceFlipped: "第 {q} 个任务开始前，翻了一张转换牌",
      lanceSwap: "换边！两个兰斯洛特交换阵营",
      lanceNone: "不换边，阵营不变",
      lanceSwapHint: "原来的好兰斯洛特现在是坏人，坏兰斯洛特现在是好人（出任务牌、湖中仙女、最后输赢都按新阵营）。",
      lanceOk: "知道了",
      lanceCardSwap: "换边",
      lanceCardNone: "不换",
      lgLance: "⚜️ 第 {q} 个任务前翻转换牌：{res}",
      // 石中剑
      excalGiveTitle: "🗡️ 队长 {s} 把石中剑交给一名其他队员",
      excalGiveHint: "车队出发！石中剑只能交给队伍里的其他人（不能给自己）。交给谁大家都看得到。",
      excalGivePick: "先点一名队员",
      excalGiveBtn: "🗡️ 交给 {s}",
      swordHolder: "🗡️ 石中剑：{s}",
      lgSwordGive: "🗡️ {l} 把石中剑交给 {s}",
      mSwordHand: "请把手机交给持剑人 {s}",
      mSwordIAm: "我是 {s}，决定用不用石中剑",
      mSwordTitle: "{s}，你拿着 🗡️ 石中剑：可以选一名其他队员翻转他的牌（成功↔失败），只有你会看到原来是什么。",
      excalPick: "🗡️ 翻 {s} 的牌",
      excalPickFirst: "先点一名队员",
      excalSkip: "不用石中剑",
      mSwordSaw: "{s} 原来出的是「{c}」，已经翻转。只有你知道。",
      mSwordDone: "知道了，交还给法官",
      lgSwordUse: "🗡️ {h} 用石中剑翻了 {t} 的牌",
      lgSwordSkip: "🗡️ {h} 拿着石中剑，没有用",
      cardsSword: "石中剑在 {s} 手里（只记录他翻了谁）：",
      cardsSwordNone: "没用",
      cardsSwordHint: "失败张数按翻转之后的牌数。",
      sc2l: "（坏兰斯洛特除外）",
      sc2obl: "（奥伯伦和坏兰斯洛特除外）",
      // rules tab
      rulesTeam: "每个任务的人数",
      rulesQ: "任务",
      rulesStar: "★ 需要 2 张失败才算失败",
      rulesBasic: "流程：队长提名队伍 → 全员公开投票，过半同意才通过（否决次数到了「强制通过规则」的上限，下一车不用投票直接出发）→ 队员暗中出成功 / 失败卡（正义方只能出成功）→ 有失败卡任务就失败。先完成 3 个任务的阵营获胜；正义方先完成 3 个时，刺客还有一次刺杀梅林的机会。",
      // night script
      sc1: "所有人闭眼，握拳放在桌前。",
      sc2: "邪恶方{ex}请睁眼，互相确认。",
      sc2ob: "（奥伯伦除外）",
      sc3: "邪恶方请闭眼。",
      sc4: "邪恶方{ex}请竖起大拇指。梅林请睁眼，看看谁是坏人。",
      sc4md: "（莫德雷德不要竖）",
      sc5: "梅林请闭眼，邪恶方放下拇指。",
      sc6: "梅林{mg}请竖起大拇指。派西维尔请睁眼，看看谁是梅林。",
      sc6mg: "和莫甘娜",
      sc7: "派西维尔请闭眼，大家放下拇指。",
      sc8: "所有人请睁眼。",
    },
    en: {
      title: "Avalon judge",
      roomTitle: "Everyone on their own phone?",
      roomHint: "Open a room and everyone joins on their own phone and account: roles are dealt automatically, and teams, votes and quest cards are all on your own phone. No passing the phone around.",
      roomOpen: "Open a room →",
      back: "← Back to games",
      toggle: "中文",
      toggleLabel: "切换到中文",
      undo: "↩︎ Undo",
      seat: "#{n}",
      phSetup: "Setup",
      phReveal: "Roles",
      phQuest: "Quest {n}",
      phAssassin: "Assassination",
      phOver: "Game over",
      tabGame: "Game",
      tabLog: "Log",
      tabRules: "Rules",
      setupTitle: "Setup",
      players: "Players",
      sides: "Good {g} · Evil {e}",
      roles: "Special roles (tap to add, tap again to remove)",
      rolesHint: "Merlin comes with the Assassin. The other seats are Loyal Servants (good) and Minions of Mordred (evil).",
      tooManyGood: "Too many special good roles (at most {n}).",
      tooManyEvil: "Too many special evil roles (at most {n}, Assassin included).",
      morganaNoPercival: "Note: without Percival, Morgana has no effect.",
      lady: "Lady of the Lake",
      ladyHint: "After quests 2, 3 and 4 its holder looks at one player's side, then hands the Lady to them (players who held it can't be chosen). Usually with 7+ players.",
      ladyOn: "On",
      ladyOff: "Off",
      mission: "Quest cards",
      missionPhone: "📱 Secretly on this phone",
      missionCards: "🃏 Real cards; the judge types in the fails",
      names: "Player names (optional)",
      deal: "🎲 Deal roles",
      revealTitle: "Pass the phone",
      revealHint: "Hand the phone to each player in turn: they tap their seat, see their role, tap \"Done\" and pass it on. Nobody else looks.",
      viewed: "seen",
      notViewed: "not seen",
      startGame: "▶️ Start the first quest",
      startNotAll: "{n} players haven't seen their role yet. Start anyway?",
      notAllSeen: "{n} players haven't seen their role yet.",
      cancel: "Cancel",
      script: "🌙 Night script (with real role cards)",
      handTo: "Hand the phone to {s}",
      handHint: "Everyone else, please look away.",
      iAm: "I'm {s}, show my role",
      youAre: "You are",
      sideGood: "Good",
      sideEvil: "Evil",
      seeEvil: "These players are evil (except Mordred): {list}",
      seeEvilNone: "You can't see any evil players.",
      seeMerlin: "Merlin is: {list}",
      seeMerlins: "One of them is Merlin, the other Morgana: {list}",
      seeTeam: "Your fellow evil players: {list}",
      seeTeamOberon: "There is one more evil player (Oberon); you don't know who.",
      seeNothing: "You don't know anyone else's role.",
      oberonAlone: "You are evil, but you don't know the other evil players and they don't know you.",
      doneHide: "Done, pass it on",
      ab_merlin: "Knows every evil player except Mordred. Stay hidden: if good wins 3 quests and the Assassin names you, evil wins.",
      ab_percival: "Knows who Merlin is (with Morgana, sees two players and can't tell which is real). Protect Merlin.",
      ab_loyal: "No special power: help good win quests by reasoning and voting.",
      ab_assassin: "Sabotage quests with your team. If good wins 3 quests, you name one player: if it's Merlin, evil wins.",
      ab_morgana: "You look like Merlin to Percival: confuse him.",
      ab_mordred: "Merlin can't see that you are evil.",
      ab_oberon: "You don't know the other evil players and they don't know you; Merlin can see you.",
      ab_minion: "No special power: you know the other evil players; secretly fail quests.",
      questTrack: "Quests",
      rejectTrack: "Rejected",
      leader: "Leader",
      needTwo: "needs 2 fails",
      pickTeam: "Leader {s} picks {k} players",
      pickHint: "Tap seats to pick ({m}/{k}).",
      submitTeam: "Propose this team, vote",
      voteTitle: "Everyone votes: approve this team?",
      voteHint: "Tap each seat to record their vote: ✓ approve → ✗ reject → not voted.",
      allYes: "All approve",
      allNo: "All reject",
      countVotes: "Count votes",
      teamIs: "Team: {list}",
      votePass: "✓ Approved ({y} yes / {n} no): go on the quest",
      voteFail: "✗ Rejected ({y} yes / {n} no): next leader",
      missionTitle: "Quest: {list}",
      missionCardsHint: "The team plays cards secretly; shuffle them and count the fails:",
      failCount: "{n} fail(s)",
      confirmFails: "Confirm",
      mHand: "Hand the phone to team member {s}",
      mHandHint: "{i}/{k} · Everyone else, please look away.",
      mIAm: "I'm {s}, play my card",
      mChoose: "{s}, choose your quest card",
      mSuccess: "✅ Success",
      mFail: "❌ Fail",
      mGoodOnly: "Good players can only play Success.",
      mDone: "Recorded. Hand the phone back to the judge or the next team member.",
      mNext: "OK",
      mAllIn: "All quest cards are in",
      mReveal: "🃏 Reveal the result",
      questOk: "Quest succeeded",
      questBad: "Quest failed",
      cardsShown: "{s} success · {f} fail",
      continue: "Continue",
      ladyTitle: "🌊 Lady of the Lake",
      ladyPick: "Holder {s}: pick a player to look at:",
      ladyHand: "Hand the phone to the Lady's holder, {s}",
      ladyIAm: "I'm {s}, show me",
      ladyResult: "{t} is",
      ladyDone: "Done, hand the Lady to {t}",
      ladyHolder: "The Lady of the Lake is with {s}",
      assTitle: "🗡️ Assassinate Merlin",
      assHint: "Good won 3 quests! Evil may discuss, then the Assassin, {s}, names Merlin.",
      assHintNoName: "Good won 3 quests! Evil may discuss, then the Assassin names Merlin.",
      assConfirm: "Assassinate {s}",
      winGood: "🛡️ Good wins",
      winEvil: "😈 Evil wins",
      rsn3ok: "Good completed 3 quests.",
      rsn3okAss: "The Assassin named {s}, who isn't Merlin.",
      rsnAssHit: "The Assassin found Merlin ({s}).",
      rsn3bad: "3 quests failed.",
      rsn5rej: "5 teams in a row were rejected.",
      allRoles: "Everyone's role",
      again: "🔁 Play again (same setup)",
      toSetup: "⚙️ Change setup",
      toScore: "🧮 Record the result",
      newGame: "Start over",
      newGameConfirm: "Abandon this game and go back to setup?",
      logEmpty: "Nothing recorded yet.",
      lgDeal: "Dealt: {n} players, special roles: {roles}",
      lgLeader: "First leader: {s}",
      lgTeam: "Quest {q} · leader {l} proposes: {list}",
      lgVote: "Vote {res}: approve {yes}; reject {no}",
      lgVoteOk: "approved",
      lgVoteNo: "rejected",
      lgQuest: "Quest {q} {res} ({f} fail)",
      lgOk: "succeeded",
      lgBad: "failed",
      lgLady: "{h} used the Lady of the Lake on {t}",
      lgAss: "The Assassin named {s}",
      lgOver: "Over: {w}",
      none: "none",
      boards: "Boards (one tap sets the roles for the player count)",
      sizeOf: "{n}p",
      tag_test: "Test",
      tag_hunzi: "Drifter",
      tag_oberon: "Oberon",
      tag_lancelot: "Lancelot",
      custom: "Custom",
      boardRoles: "This board: {list}; the other seats are Loyal Servants / Minions",
      big12: "11–12 players is a house extension: 7 good, 4 / 5 evil; quests 3-4-5-6-6, the 4th needs 2 fails.",
      test2: "2-player test: 1 good and 1 evil, quests 1-2-1-2-2, only to try the flow.",
      sw_lady: "Lady of the Lake",
      swSub_lady: "After quests 2, 3 and 4 its holder looks at one player's side",
      sw_excal: "Excalibur",
      swSub_excal: "The leader gives it to another team member, who may flip one quest card",
      sw_openVotes: "Open votes",
      swSub_openVotes: "The log shows who voted what; off: only the counts",
      sw_randomLeader: "Random first leader",
      swSub_randomLeader: "Off: seat 1 leads first",
      forceRule: "Forced team rule",
      force_round3: "3 per quest",
      force_round5: "5 per quest",
      force_game5: "5 per game",
      force_game7: "7 per game",
      forceHint_round3: "After 2 rejected teams in a quest, the 3rd team goes without a vote.",
      forceHint_round5: "After 4 rejected teams in a quest, the 5th team goes without a vote.",
      forceHint_game5: "After 4 rejections in the game, the next team goes without a vote (then the count starts again).",
      forceHint_game7: "After 6 rejections in the game, the next team goes without a vote (then the count starts again).",
      forceMark_round3: "3rd: straight to quest",
      forceMark_round5: "5th: straight to quest",
      forceMark_game5: "5th in game: straight to quest",
      forceMark_game7: "7th in game: straight to quest",
      rejectTrackGame: "Rejected (game)",
      pickTeamForce: "🚀 Straight to quest: leader {s} picks {k} players, no vote",
      submitForce: "🚀 Go on the quest",
      lgForce: "🚀 Straight to quest (rejection limit reached, no vote)",
      lgVoteHidden: "Vote {res}: {y} approve, {n} reject (votes not shown)",
      ab_hunzi: "Pick a player to follow at the start: you don't know their role; their side is your side and you win when they win.",
      hunziPick: "🃏 Tap the player you follow (not yourself), then tap Done.",
      hunziKnow: "🃏 You follow {s}: their side is yours. You may play Fail; if they're good, it counts as Success.",
      hunziNeed: "The Drifter hasn't picked whom to follow: let them look at their role again and pick.",
      hunziCard: "You're the Drifter: you may play Fail; if the player you follow is good, it counts as Success.",
      follows: "follows {s}",
      hunziSide: "Your side is whoever you follow",
      nowSide: "ended on the {t} side",
      ab_lancelot_good: "From quest 3 on, a loyalty card is turned before each quest; on a swap you and evil Lancelot change sides.",
      ab_lancelot_evil: "From quest 3 on, a loyalty card is turned before each quest; on a swap you and good Lancelot change sides. You don't know the other evil players; Merlin sees you.",
      lanceKnow: "⚜️ From quest 3 on, a loyalty card is turned before each quest (2 swaps among 7 cards); on a swap the two Lancelots change sides.",
      lanceKnowEvil: "⚜️ Evil Lancelot doesn't open eyes with the other evil players.",
      seeTeamLance: "There's also evil Lancelot; you don't know who.",
      lanceTrack: "Loyalty",
      lanceQ: "Before quest {q}",
      lanceLeft: "⚜️ {k} loyalty cards left ({s} swaps) · swapped {w} times",
      lanceFlipped: "Before quest {q} a loyalty card was turned",
      lanceSwap: "Swap! The two Lancelots change sides",
      lanceNone: "No swap",
      lanceSwapHint: "The good Lancelot is now evil and the evil one good (for quest cards, the Lady and who wins).",
      lanceOk: "OK",
      lanceCardSwap: "Swap",
      lanceCardNone: "No swap",
      lgLance: "⚜️ Loyalty card before quest {q}: {res}",
      excalGiveTitle: "🗡️ Leader {s} gives Excalibur to another team member",
      excalGiveHint: "The team sets off! Excalibur goes to someone else on the team (not the leader). Everyone sees who gets it.",
      excalGivePick: "Tap a team member first",
      excalGiveBtn: "🗡️ Give it to {s}",
      swordHolder: "🗡️ Excalibur: {s}",
      lgSwordGive: "🗡️ {l} gave Excalibur to {s}",
      mSwordHand: "Hand the phone to Excalibur's holder {s}",
      mSwordIAm: "I'm {s}: decide on Excalibur",
      mSwordTitle: "{s}, you hold 🗡️ Excalibur: you may flip one other team member's card (success ↔ fail); only you see what it was.",
      excalPick: "🗡️ Flip {s}'s card",
      excalPickFirst: "Tap a team member first",
      excalSkip: "Don't use Excalibur",
      mSwordSaw: "{s} played \"{c}\"; it's flipped now. Only you know.",
      mSwordDone: "OK, hand back to the judge",
      lgSwordUse: "🗡️ {h} flipped {t}'s card with Excalibur",
      lgSwordSkip: "🗡️ {h} held Excalibur and didn't use it",
      cardsSword: "{s} holds Excalibur (just record whose card they flipped):",
      cardsSwordNone: "Not used",
      cardsSwordHint: "Count the fails after the flip.",
      sc2l: " (not evil Lancelot)",
      sc2obl: " (not Oberon or evil Lancelot)",
      rulesTeam: "Team size per quest",
      rulesQ: "Quest",
      rulesStar: "★ needs 2 fail cards to fail",
      rulesBasic: "The leader proposes a team → everyone votes openly; more than half must approve (once the forced team rule's limit of rejections is reached, the next team goes without a vote) → team members secretly play Success / Fail (good must play Success) → any Fail card fails the quest. The first side to 3 quests wins; if good gets there first, the Assassin gets one try to name Merlin.",
      sc1: "Everyone close your eyes and put a fist on the table.",
      sc2: "Evil players{ex}, open your eyes and look at each other.",
      sc2ob: " (not Oberon)",
      sc3: "Evil players, close your eyes.",
      sc4: "Evil players{ex}, thumbs up. Merlin, open your eyes and see the evil players.",
      sc4md: " (not Mordred)",
      sc5: "Merlin, close your eyes. Evil players, thumbs down.",
      sc6: "Merlin{mg}, thumbs up. Percival, open your eyes and see Merlin.",
      sc6mg: " and Morgana",
      sc7: "Percival, close your eyes. Everyone, thumbs down.",
      sc8: "Everyone open your eyes.",
    },
  };
  const tr = (k, vars = {}) => String(STR[lang()][k] ?? STR.zh[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
  const roleName = (r) => (ROLES[r] ? ROLES[r][lang()] : r);

  // ---------- state ----------
  const KEY = "hv-avalon-game";
  const UKEY = "hv-avalon-undo";
  const store = {
    get: (k, d) => {
      try {
        const v = JSON.parse(localStorage.getItem(k));
        return v ?? d;
      } catch {
        return d;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch {}
    },
  };
  // New games start like a new room: 5人 board, no Lady / Excalibur, open votes, seat 1 leads, 单轮3次.
  const freshCfg = () => ({ board: "p5", n: 5, names: [], roles: [...MPM], lady: false, excal: false, openVotes: true, randomLeader: false, force: "round3", mission: "phone" });
  const fresh = (cfg = freshCfg()) => ({ phase: "setup", cfg, seats: [], viewed: [], leader: 0, quest: 0, results: [], rejects: 0, grejects: 0, team: [], votes: {}, mission: null, lady: null, sword: null, lance: null, winner: null, reason: "", log: [] });
  let S = store.get(KEY, null) || fresh();
  let undoStack = store.get(UKEY, []);
  // Screen-only state (not saved, not undone): what the phone is showing right now.
  let ui = { tab: "game", reveal: null, step: "" };

  const save = () => {
    store.set(KEY, S);
    store.set(UKEY, undoStack);
  };
  // Every step that changes the game goes through commit, so ↩︎ can take it back.
  function commit(fn) {
    undoStack.push(JSON.stringify(S));
    if (undoStack.length > 60) undoStack.shift();
    fn();
    save();
    render();
  }
  function undo() {
    if (!undoStack.length) return;
    S = JSON.parse(undoStack.pop());
    ui = { tab: ui.tab, reveal: null, step: "" };
    save();
    render();
  }

  const n = () => S.cfg.n;
  const sName = (i) => {
    const nm = String(S.cfg.names[i] || "").trim();
    return nm ? `${tr("seat", { n: i + 1 })} ${nm}` : tr("seat", { n: i + 1 });
  };
  const list = (seats) => (seats.length ? seats.map(sName).join(lang() === "zh" ? "、" : ", ") : tr("none"));
  const roleOf = (i) => S.seats[i] && S.seats[i].role;
  const teamOf = (i) => (ROLES[roleOf(i)] || {}).team;
  // The side a seat is on now: 兰斯洛特 swap sides with each 换边 card; a 混子 is on the side of whoever they follow.
  const sideOf = (i, d = 0) => {
    const r = roleOf(i);
    if (r === "lancelot_good" || r === "lancelot_evil") return (r === "lancelot_good") === ((S.lance ? S.lance.swaps : 0) % 2 === 0) ? "good" : "evil";
    if (r === "hunzi") {
      const f = S.seats[i].follow;
      return f == null || d > 3 ? "good" : sideOf(f, d + 1);
    }
    return teamOf(i);
  };
  const has = (r) => S.seats.some((s) => s.role === r);
  const log = (text) => S.log.push({ q: S.quest + 1, text });
  const rand = (k) => {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] % k;
  };
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = rand(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // ---------- setup ----------
  function roleCheck(cfg) {
    const evil = EVIL_COUNT[cfg.n], good = cfg.n - evil;
    const all = expand(cfg.roles);
    const g = all.filter((r) => ROLES[r].team === "good").length;
    const e = all.filter((r) => ROLES[r].team === "evil").length;
    if (g > good) return tr("tooManyGood", { n: good });
    if (e > evil) return tr("tooManyEvil", { n: evil });
    return "";
  }
  function deal() {
    const cfg = S.cfg;
    if (roleCheck(cfg)) return;
    const evil = EVIL_COUNT[cfg.n];
    const specials = expand(cfg.roles);
    const good = specials.filter((r) => ROLES[r].team === "good");
    const bad = specials.filter((r) => ROLES[r].team === "evil");
    while (good.length < cfg.n - evil) good.push("loyal");
    while (bad.length < evil) bad.push("minion");
    commit(() => {
      const keep = S.cfg;
      S = fresh(keep);
      S.seats = shuffle([...good, ...bad]).map((role) => ({ role }));
      S.viewed = S.seats.map(() => false);
      S.leader = cfg.randomLeader ? rand(cfg.n) : 0;
      if (cfg.lady) S.lady = { holder: (S.leader - 1 + cfg.n) % cfg.n, used: [] };
      if (cfg.roles.includes("lancelot")) S.lance = { left: { swap: 2, none: 5 }, swaps: 0, log: [] };
      S.phase = "reveal";
      log(tr("lgDeal", { n: cfg.n, roles: specials.map(roleName).join(lang() === "zh" ? "、" : ", ") || tr("none") }));
    });
  }

  // What a role sees when it looks at the phone.
  function knowledge(i) {
    const r = roleOf(i);
    const all = S.seats.map((_, k) => k);
    const evil = all.filter((k) => teamOf(k) === "evil");
    if (r === "merlin") {
      const seen = evil.filter((k) => roleOf(k) !== "mordred"); // incl. 奥伯伦 and 坏兰斯洛特
      return [seen.length ? tr("seeEvil", { list: list(seen) }) : tr("seeEvilNone")];
    }
    if (r === "percival") {
      const m = all.filter((k) => roleOf(k) === "merlin" || roleOf(k) === "morgana");
      if (!m.length) return [tr("seeNothing")];
      return [m.length > 1 ? tr("seeMerlins", { list: list(m) }) : tr("seeMerlin", { list: list(m) })];
    }
    if (r === "oberon") return [tr("oberonAlone")];
    if (r === "lancelot_good") return [tr("lanceKnow")];
    if (r === "lancelot_evil") return [tr("lanceKnow"), tr("lanceKnowEvil")];
    if (r === "hunzi") return [tr("hunziPick")];
    if (ROLES[r] && ROLES[r].team === "evil") {
      // 奥伯伦 and 坏兰斯洛特 don't open their eyes with the others
      const mates = evil.filter((k) => k !== i && roleOf(k) !== "oberon" && roleOf(k) !== "lancelot_evil");
      const out = [mates.length ? tr("seeTeam", { list: list(mates) }) : tr("seeNothing")];
      if (has("oberon")) out.push(tr("seeTeamOberon"));
      if (has("lancelot_evil")) out.push(tr("seeTeamLance"));
      return out;
    }
    return [tr("seeNothing")];
  }

  // ---------- quests ----------
  const teamSize = () => TEAM[n()][S.quest];
  const nextLeader = () => (S.leader + 1) % n();
  const forceInfo = () => {
    const f = S.cfg.force || "round3";
    const game = f.startsWith("game");
    return { f, game, limit: FORCE_LIMIT[f] || 2, count: (game ? S.grejects : S.rejects) || 0 };
  };
  // 直接发车: enough rejections, so this team goes on the quest without a vote.
  const forced = () => {
    const x = forceInfo();
    return x.count >= x.limit;
  };
  // The team is on its way: the leader hands out Excalibur first if it's in the game.
  function launch() {
    if (S.cfg.excal) {
      S.phase = "excalGive";
      S.pick = null;
    } else toMission();
  }
  function toMission() {
    S.phase = "mission";
    S.mission = { order: [...S.team].sort((a, b) => a - b), cards: [], done: false, shown: null, excal: false };
    ui.step = "hand";
  }
  function finishVote() {
    const yes = S.seats.map((_, i) => i).filter((i) => S.votes[i] === true);
    const no = S.seats.map((_, i) => i).filter((i) => S.votes[i] === false);
    const pass = yes.length * 2 > n();
    commit(() => {
      const res = tr(pass ? "lgVoteOk" : "lgVoteNo");
      log(S.cfg.openVotes === false ? tr("lgVoteHidden", { res, y: yes.length, n: no.length }) : tr("lgVote", { res, yes: list(yes), no: list(no) }));
      if (pass) launch();
      else {
        S.rejects += 1;
        S.grejects = (S.grejects || 0) + 1;
        S.leader = nextLeader();
        S.team = [];
        S.votes = {};
        S.phase = "team";
      }
    });
  }
  function questResult(fails) {
    commit(() => {
      const need = failsNeeded(n(), S.quest);
      const ok = fails < need;
      S.results[S.quest] = { ok, fails, team: [...S.team] };
      log(tr("lgQuest", { q: S.quest + 1, res: tr(ok ? "lgOk" : "lgBad"), f: fails }));
      S.rejects = 0;
      S.votes = {};
      S.sword = null;
      const okN = S.results.filter((x) => x && x.ok).length;
      const badN = S.results.filter((x) => x && !x.ok).length;
      if (badN >= 3) return over("evil", tr("rsn3bad"));
      if (okN >= 3) {
        if (has("assassin") && has("merlin")) {
          S.phase = "assassin";
          S.pick = null;
          return;
        }
        return over("good", tr("rsn3ok"));
      }
      const done = S.quest;
      S.quest += 1;
      S.leader = nextLeader();
      S.team = [];
      S.mission = null;
      // 兰斯洛特: from the 3rd quest on, a loyalty card is turned before each quest (2 换边 among 7 cards).
      if (S.lance && S.quest >= 2) {
        const L = S.lance.left;
        const swap = L.swap + L.none > 0 && rand(L.swap + L.none) < L.swap;
        if (L.swap + L.none > 0) {
          if (swap) L.swap -= 1;
          else L.none -= 1;
          if (swap) S.lance.swaps += 1;
          S.lance.log.push({ quest: S.quest, swap });
          log(tr("lgLance", { q: S.quest + 1, res: tr(swap ? "lanceSwap" : "lanceNone") }));
          ui.lancePop = S.quest;
        }
      }
      if (S.lady && done >= 1 && done <= 3) {
        S.phase = "lady";
        S.pick = null;
      } else S.phase = "team";
    });
  }
  function over(winner, reason) {
    S.winner = winner;
    S.reason = reason;
    S.phase = "over";
    log(tr("lgOver", { w: tr(winner === "good" ? "winGood" : "winEvil") }) + " · " + reason);
  }

  // ---------- rendering ----------
  const phaseText = () =>
    S.phase === "setup" ? tr("phSetup")
      : S.phase === "reveal" ? tr("phReveal")
      : S.phase === "assassin" ? tr("phAssassin")
      : S.phase === "over" ? tr("phOver")
      : tr("phQuest", { n: S.quest + 1 });
  function render() {
    document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
    document.title = `${tr("title")} · ${lang() === "zh" ? "欢乐小镇桌游" : "Happy Village Board Games"}`;
    $("av-title").textContent = tr("title");
    $("av-back").textContent = tr("back");
    $("lang-toggle").textContent = tr("toggle");
    $("lang-toggle").setAttribute("aria-label", tr("toggleLabel"));
    $("av-phase").textContent = phaseText();
    $("av-phase").className = `ww-phase${S.phase === "reveal" || S.phase === "assassin" ? " night" : S.phase === "setup" ? "" : " day"}`;
    $("av-undo").textContent = tr("undo");
    $("av-undo").disabled = !undoStack.length;
    const tabs = S.phase === "setup" ? "" : `<div class="ww-tabs">${["game", "log", "rules"].map((k) => `<button type="button" data-tab="${k}" class="${ui.tab === k ? "on" : ""}">${esc(tr("tab" + k[0].toUpperCase() + k.slice(1)))}</button>`).join("")}</div>`;
    let body;
    if (S.phase === "setup") body = setupHtml();
    else if (ui.tab === "log") body = logHtml();
    else if (ui.tab === "rules") body = rulesHtml();
    else body = gameHtml();
    $("app").innerHTML = tabs + body;
    $("modal").innerHTML = modalHtml();
  }

  function setupHtml() {
    const cfg = S.cfg;
    const evil = EVIL_COUNT[cfg.n];
    const err = roleCheck(cfg);
    const chip = (on, act, args, label) => `<button type="button" class="ww-chip${on ? " on" : ""}" data-act="${act}" data-args="${esc(args)}">${label}</button>`;
    const preset = PRESETS.find((b) => b.id === cfg.board) || null; // null: 自定义
    const presets = PRESETS.map((b) => `<button type="button" class="av-preset${preset === b ? " on" : ""}" data-act="board" data-args="${b.id}"><b>${esc(tr("sizeOf", { n: b.size }))}</b>${b.tag ? `<small>${esc(tr("tag_" + b.tag))}</small>` : ""}</button>`).join("")
      + `<button type="button" class="av-preset custom${preset ? "" : " on"}" data-act="board" data-args=""><b>${esc(tr("custom"))}</b></button>`;
    const sw = (key, on) => `<button type="button" class="av-sw${on ? " on" : ""}" data-act="sw" data-args="${key}" role="switch" aria-checked="${on}">
        <span class="av-sw-txt"><b>${esc(tr("sw_" + key))}</b><small>${esc(tr("swSub_" + key))}</small></span><i class="av-sw-knob"></i></button>`;
    const force = cfg.force || "round3";
    const roleList = (rs) => expand(rs).map(roleName).join(lang() === "zh" ? "、" : ", ");
    const names = Array.from({ length: cfg.n }, (_, i) =>
      `<label class="av-name"><span>${esc(tr("seat", { n: i + 1 }))}</span><input data-name="${i}" maxlength="12" value="${esc(cfg.names[i] || "")}"></label>`).join("");
    return `<section class="ww-card">
      <h2>${esc(tr("setupTitle"))}</h2>
      <p class="hint">${esc(tr("boards"))}</p>
      <div class="av-presets">${presets}</div>
      ${preset ? `<p class="hint">${esc(tr("boardRoles", { list: roleList(preset.roles) }))}</p>`
        : `<p class="hint">${esc(tr("players"))}</p>
          <div class="ww-palette">${[5, 6, 7, 8, 9, 10, 11, 12].map((k) => chip(cfg.n === k, "setN", k, k)).join("")}</div>
          <p class="hint">${esc(tr("roles"))}</p>
          <div class="ww-palette">${OPTIONAL.map((r) => chip(cfg.roles.includes(r), "togRole", r, `${ROLES[r].icon} ${esc(roleName(r))}${r === "merlin" ? ` + ${ROLES.assassin.icon} ${esc(roleName("assassin"))}` : ""}`)).join("")}</div>
          <p class="hint">${esc(tr("rolesHint"))}</p>`}
      <p class="ww-counts">${esc(tr("sides", { g: cfg.n - evil, e: evil }))}</p>
      ${err ? `<p class="bad">${esc(err)}</p>` : ""}
      ${cfg.n === 2 ? `<p class="hint">${esc(tr("test2"))}</p>` : cfg.n >= 11 ? `<p class="hint">${esc(tr("big12"))}</p>` : ""}
      ${cfg.roles.includes("morgana") && !cfg.roles.includes("percival") ? `<p class="hint">${esc(tr("morganaNoPercival"))}</p>` : ""}
      <div class="av-sws">${sw("lady", !!cfg.lady)}${sw("excal", !!cfg.excal)}${sw("openVotes", cfg.openVotes !== false)}${sw("randomLeader", !!cfg.randomLeader)}
        <div class="av-sw av-sw-force"><span class="av-sw-txt"><b>${esc(tr("forceRule"))}</b><small>${esc(tr("forceHint_" + force))}</small></span>
          <div class="av-seg two">${FORCE.map((f) => `<button type="button" class="${force === f ? "on" : ""}" data-act="force" data-args="${f}">${esc(tr("force_" + f))}</button>`).join("")}</div></div>
      </div>
      <hr class="ww-hr">
      <p class="hint">${esc(tr("mission"))}</p>
      <div class="ww-palette">${chip(cfg.mission === "phone", "setMission", "phone", esc(tr("missionPhone")))}${chip(cfg.mission === "cards", "setMission", "cards", esc(tr("missionCards")))}</div>
      <hr class="ww-hr">
      <p class="hint">${esc(tr("names"))}</p>
      <div class="av-names">${names}</div>
      <div class="ww-btns"><button class="ww-b" type="button" data-act="deal"${err ? " disabled" : ""}>${esc(tr("deal"))}</button></div>
    </section>
    <section class="ww-card"><h2>🌐 ${esc(tr("roomTitle"))}</h2><p class="hint">${esc(tr("roomHint"))}</p><div class="ww-btns"><a class="ww-b sec av-link" href="avalon-room.html">${esc(tr("roomOpen"))}</a></div></section>`;
  }

  // The quest track, the rejection track, the leader and the Lady.
  function boardHtml() {
    const sizes = TEAM[n()];
    const q = sizes.map((k, i) => {
      const r = S.results[i];
      const cls = r ? (r.ok ? "ok" : "bad") : i === S.quest && S.phase !== "over" ? "cur" : "";
      return `<span class="av-q ${cls}" title="${failsNeeded(n(), i) > 1 ? esc(tr("needTwo")) : ""}"><b>${r ? (r.ok ? "✓" : "✗") : k}</b>${failsNeeded(n(), i) > 1 ? "<i>★</i>" : ""}</span>`;
    }).join("");
    const fo = forceInfo();
    const rj = Array.from({ length: fo.limit }, (_, i) => `<span class="av-rj${i < fo.count ? " on" : ""}"></span>`).join("")
      + `<span class="av-rj-force${forced() && S.phase === "team" ? " on" : ""}">🚀 ${esc(tr("forceMark_" + fo.f))}</span>`;
    const L = S.lance;
    const lance = L ? `<div class="av-track av-lancetrack"><span class="av-lbl">${esc(tr("lanceTrack"))}</span>${[2, 3, 4].map((qq) => {
        const x = L.log.find((e) => e.quest === qq);
        return `<span class="av-lc ${x ? (x.swap ? "swap" : "none") : ""}" title="${esc(tr("lanceQ", { q: qq + 1 }))}"><b>${x ? (x.swap ? "🔄" : "➖") : "🂠"}</b><i>${qq + 1}</i></span>`;
      }).join("")}</div>
      <p class="av-who">${esc(tr("lanceLeft", { k: L.left.swap + L.left.none, s: L.left.swap, w: L.swaps }))}</p>` : "";
    return `<section class="ww-card av-board">
      <div class="av-track"><span class="av-lbl">${esc(tr("questTrack"))}</span>${q}</div>
      <div class="av-track av-rjtrack"><span class="av-lbl">${esc(tr(fo.game ? "rejectTrackGame" : "rejectTrack"))}</span>${rj}</div>
      ${lance}
      ${S.phase !== "over" ? `<p class="av-who">👑 ${esc(tr("leader"))}：<b>${esc(sName(S.leader))}</b>${S.lady ? ` · 🌊 ${esc(tr("ladyHolder", { s: sName(S.lady.holder) }))}` : ""}${S.sword != null ? ` · ${esc(tr("swordHolder", { s: sName(S.sword) }))}` : ""}</p>` : ""}
    </section>`;
  }
  const seatGrid = (opts) =>
    `<div class="ww-grid">${S.seats.map((_, i) => {
      const o = opts(i) || {};
      return `<button type="button" class="ww-seat${o.cls ? " " + o.cls : ""}" ${o.attrs || ""}${o.disabled ? " disabled" : ""}><span class="no">${i + 1}</span><span class="rl">${esc(o.label ?? (S.cfg.names[i] || ""))}</span>${o.tag ? `<span class="tags">${o.tag}</span>` : ""}</button>`;
    }).join("")}</div>`;

  function gameHtml() {
    if (S.phase === "reveal") return revealHtml();
    let main = "";
    if (S.phase === "team") {
      const k = teamSize();
      const fz = forced();
      main = `<section class="ww-card${fz ? " av-forcecard" : ""}">
        <h2>${esc(tr(fz ? "pickTeamForce" : "pickTeam", { s: sName(S.leader), k }))}</h2>
        <p class="hint">${esc(tr("pickHint", { m: S.team.length, k }))}${failsNeeded(n(), S.quest) > 1 ? ` · ★ ${esc(tr("needTwo"))}` : ""}</p>
        ${seatGrid((i) => ({ cls: S.team.includes(i) ? "sel" : "", attrs: `data-tap="team" data-seat="${i}"`, tag: i === S.leader ? "👑" : "" }))}
        <div class="ww-btns"><button class="ww-b${fz ? " gold" : ""}" type="button" data-act="submitTeam"${S.team.length === k ? "" : " disabled"}>${esc(tr(fz ? "submitForce" : "submitTeam"))}</button></div>
      </section>`;
    } else if (S.phase === "excalGive") {
      main = `<section class="ww-card pending">
        <h2>${esc(tr("excalGiveTitle", { s: sName(S.leader) }))}</h2>
        <p class="hint">${esc(tr("excalGiveHint"))}</p>
        ${seatGrid((i) => ({ cls: S.pick === i ? "sel" : S.team.includes(i) ? "" : "dim", attrs: `data-tap="pick" data-seat="${i}"`, disabled: !S.team.includes(i) || i === S.leader, tag: i === S.leader ? "👑" : S.team.includes(i) ? "⚔️" : "" }))}
        <div class="ww-btns"><button class="ww-b gold" type="button" data-act="excalGive"${S.pick == null ? " disabled" : ""}>${esc(S.pick == null ? tr("excalGivePick") : tr("excalGiveBtn", { s: sName(S.pick) }))}</button></div>
      </section>`;
    } else if (S.phase === "vote") {
      const set = Object.keys(S.votes).length;
      const yes = Object.values(S.votes).filter((v) => v === true).length;
      main = `<section class="ww-card">
        <h2>${esc(tr("voteTitle"))}</h2>
        <p class="hint">${esc(tr("teamIs", { list: list(S.team) }))}</p>
        <p class="hint">${esc(tr("voteHint"))}</p>
        ${seatGrid((i) => ({ cls: S.votes[i] === true ? "av-yes" : S.votes[i] === false ? "av-no" : "", attrs: `data-tap="vote" data-seat="${i}"`, label: S.votes[i] === true ? "✓" : S.votes[i] === false ? "✗" : S.cfg.names[i] || "", tag: S.team.includes(i) ? "⚔️" : "" }))}
        <div class="ww-btns">
          <button class="ww-b sec" type="button" data-act="allVote" data-args="1">${esc(tr("allYes"))}</button>
          <button class="ww-b sec" type="button" data-act="allVote" data-args="0">${esc(tr("allNo"))}</button>
        </div>
        <div class="ww-btns"><button class="ww-b ${yes * 2 > n() ? "green" : "red"}" type="button" data-act="countVotes"${set === n() ? "" : " disabled"}>${esc(set === n() ? tr(yes * 2 > n() ? "votePass" : "voteFail", { y: yes, n: n() - yes }) : tr("countVotes"))}</button></div>
      </section>`;
    } else if (S.phase === "mission") main = missionHtml();
    else if (S.phase === "lady") main = ladyHtml();
    else if (S.phase === "assassin") {
      const ass = S.seats.findIndex((s) => s.role === "assassin");
      main = `<section class="ww-card pending">
        <h2>${esc(tr("assTitle"))}</h2>
        <p class="hint">${esc(tr("assHintNoName"))}</p>
        ${seatGrid((i) => ({ cls: S.pick === i ? "sel" : "", attrs: `data-tap="pick" data-seat="${i}"`, disabled: i === ass }))}
        <div class="ww-btns"><button class="ww-b red" type="button" data-act="assassinate"${S.pick == null ? " disabled" : ""}>${esc(S.pick == null ? tr("assTitle") : tr("assConfirm", { s: sName(S.pick) }))}</button></div>
      </section>`;
    } else if (S.phase === "over") main = overHtml();
    return boardHtml() + main + (S.phase !== "over" ? `<div class="ww-btns"><button class="ww-b sec" type="button" data-act="restart">${esc(tr("newGame"))}</button></div>` : "");
  }

  function revealHtml() {
    const left = S.viewed.filter((v) => !v).length;
    return `<section class="ww-card">
      <h2>${esc(tr("revealTitle"))}</h2>
      <p class="hint">${esc(tr("revealHint"))}</p>
      ${seatGrid((i) => ({ cls: S.viewed[i] ? "av-seen" : "", attrs: `data-tap="reveal" data-seat="${i}"`, label: S.cfg.names[i] || tr(S.viewed[i] ? "viewed" : "notViewed"), tag: S.viewed[i] ? "✓" : "" }))}
      <div class="ww-btns"><button class="ww-b green" type="button" data-act="start">${esc(tr("startGame"))}</button></div>
      ${left ? `<p class="ww-counts">${esc(tr("notAllSeen", { n: left }))}</p>` : ""}
    </section>
    <details class="ww-card av-script"><summary>${esc(tr("script"))}</summary><ol>${scriptLines().map((l) => `<li>${esc(l)}</li>`).join("")}</ol></details>
    <div class="ww-btns"><button class="ww-b sec" type="button" data-act="restart">${esc(tr("newGame"))}</button></div>`;
  }
  function scriptLines() {
    const out = [tr("sc1"), tr("sc2", { ex: has("oberon") || has("lancelot_evil") ? tr(has("oberon") && has("lancelot_evil") ? "sc2obl" : has("oberon") ? "sc2ob" : "sc2l") : "" }), tr("sc3")];
    if (has("merlin")) out.push(tr("sc4", { ex: has("mordred") ? tr("sc4md") : "" }), tr("sc5"));
    if (has("percival")) out.push(tr("sc6", { mg: has("morgana") ? tr("sc6mg") : "" }), tr("sc7"));
    out.push(tr("sc8"));
    return out;
  }

  function missionHtml() {
    const m = S.mission;
    const k = m.order.length;
    if (S.cfg.mission === "cards") {
      return `<section class="ww-card">
        <h2>${esc(tr("missionTitle", { list: list(m.order) }))}</h2>
        <p class="hint">${esc(tr("missionCardsHint"))}${failsNeeded(n(), S.quest) > 1 ? ` ★ ${esc(tr("needTwo"))}` : ""}</p>
        <div class="ww-palette">${Array.from({ length: k + 1 }, (_, f) => `<button type="button" class="ww-chip${ui.fails === f ? " on" : ""}" data-act="setFails" data-args="${f}">${esc(tr("failCount", { n: f }))}</button>`).join("")}</div>
        ${S.sword != null ? `<p class="hint">${esc(tr("cardsSword", { s: sName(S.sword) }))}</p>
        <div class="ww-palette">${[-1, ...m.order.filter((i) => i !== S.sword)].map((i) => `<button type="button" class="ww-chip${(ui.swordT ?? -1) === i ? " on" : ""}" data-act="setSwordT" data-args="${i}">${esc(i < 0 ? tr("cardsSwordNone") : tr("excalPick", { s: sName(i) }))}</button>`).join("")}</div>
        <p class="hint">${esc(tr("cardsSwordHint"))}</p>` : ""}
        <div class="ww-btns"><button class="ww-b" type="button" data-act="confirmFails"${ui.fails == null ? " disabled" : ""}>${esc(tr("confirmFails"))}</button></div>
      </section>`;
    }
    if (m.cards.length < k) {
      const who = m.order[m.cards.length];
      return `<section class="ww-card ww-center">
        <h2>${esc(tr("missionTitle", { list: list(m.order) }))}</h2>
        <p class="big">${esc(tr("mHand", { s: sName(who) }))}</p>
        <p class="hint">${esc(tr("mHandHint", { i: m.cards.length + 1, k }))}</p>
        <div class="ww-btns"><button class="ww-b" type="button" data-act="mOpen">${esc(tr("mIAm", { s: sName(who) }))}</button></div>
      </section>`;
    }
    if (!m.shown && S.sword != null && !m.excal) {
      return `<section class="ww-card ww-center">
        <h2>${esc(tr("mAllIn"))}</h2>
        <p class="big">${esc(tr("mSwordHand", { s: sName(S.sword) }))}</p>
        <p class="hint">${esc(tr("handHint"))}</p>
        <div class="ww-btns"><button class="ww-b gold" type="button" data-act="swordOpen">${esc(tr("mSwordIAm", { s: sName(S.sword) }))}</button></div>
      </section>`;
    }
    if (!m.shown) {
      return `<section class="ww-card ww-center">
        <h2>${esc(tr("mAllIn"))}</h2>
        <div class="ww-btns"><button class="ww-b gold" type="button" data-act="mReveal">${esc(tr("mReveal"))}</button></div>
      </section>`;
    }
    const fails = m.shown.filter((c) => !c).length;
    const ok = fails < failsNeeded(n(), S.quest);
    return `<section class="ww-card ww-center">
      <div class="av-cards">${m.shown.map((c) => `<span class="av-card ${c ? "ok" : "bad"}">${c ? "✅" : "❌"}</span>`).join("")}</div>
      <p class="hint">${esc(tr("cardsShown", { s: m.shown.length - fails, f: fails }))}</p>
      <div class="ww-result ${ok ? "g" : "w"}">${esc(tr(ok ? "questOk" : "questBad"))}</div>
      <div class="ww-btns"><button class="ww-b" type="button" data-act="questDone">${esc(tr("continue"))}</button></div>
    </section>`;
  }

  function ladyHtml() {
    const h = S.lady.holder;
    return `<section class="ww-card pending">
      <h2>${esc(tr("ladyTitle"))}</h2>
      <p class="hint">${esc(tr("ladyPick", { s: sName(h) }))}</p>
      ${seatGrid((i) => ({ cls: S.pick === i ? "sel" : S.lady.used.includes(i) ? "dim" : "", attrs: `data-tap="pick" data-seat="${i}"`, disabled: i === h || S.lady.used.includes(i), tag: i === h ? "🌊" : "" }))}
      <div class="ww-btns"><button class="ww-b" type="button" data-act="ladyOpen"${S.pick == null ? " disabled" : ""}>${esc(tr("ladyHand", { s: sName(h) }))}</button></div>
    </section>`;
  }

  function overHtml() {
    const good = S.winner === "good";
    const rows = S.seats.map((s, i) => {
      const side = sideOf(i);
      const extra = s.role === "hunzi" ? tr("follows", { s: s.follow != null ? sName(s.follow) : tr("none") }) + " · " : "";
      const moved = side !== ROLES[s.role].team || s.role === "hunzi" ? ` <small>${esc(extra + tr("nowSide", { t: tr(side === "good" ? "sideGood" : "sideEvil") }))}</small>` : "";
      return `<div class="ww-row"><span>${esc(sName(i))}</span><span class="${side === "good" ? "av-good" : "bad"}">${ROLES[s.role].icon} ${esc(roleName(s.role))}${moved}</span></div>`;
    }).join("");
    return `<section class="ww-card win${good ? "" : " wolfwin"}">
      <div class="ww-result ${good ? "g" : "w"}">${esc(tr(good ? "winGood" : "winEvil"))}</div>
      <p class="hint" style="margin-top:8px">${esc(S.reason)}</p>
    </section>
    <section class="ww-card"><h2>${esc(tr("allRoles"))}</h2>${rows}</section>
    <div class="ww-btns">
      <button class="ww-b green" type="button" data-act="again">${esc(tr("again"))}</button>
      <button class="ww-b sec" type="button" data-act="toSetup">${esc(tr("toSetup"))}</button>
    </div>
    <div class="ww-btns"><a class="ww-b gold av-link" href="score.html?game=${encodeURIComponent(GAME_ID)}">${esc(tr("toScore"))}</a></div>`;
  }

  function logHtml() {
    if (!S.log.length) return `<section class="ww-card"><p class="hint">${esc(tr("logEmpty"))}</p></section>`;
    let lastQ = null;
    const lines = S.log.map((e) => {
      const head = e.q !== lastQ && S.phase !== "reveal" ? `<div class="r">${esc(tr("phQuest", { n: e.q }))}</div>` : "";
      lastQ = e.q;
      return head + `<div class="e">${esc(e.text)}</div>`;
    });
    return `<section class="ww-card ww-log">${lines.join("")}</section>`;
  }
  function rulesHtml() {
    const rows = [5, 6, 7, 8, 9, 10, 11, 12]
      .map((k) => `<tr${k === n() ? ' class="on"' : ""}><th>${k}</th>${TEAM[k].map((x, i) => `<td>${x}${failsNeeded(k, i) > 1 ? "★" : ""}</td>`).join("")}<td>${k - EVIL_COUNT[k]} / ${EVIL_COUNT[k]}</td></tr>`)
      .join("");
    return `<section class="ww-card">
      <h2>${esc(tr("rulesTeam"))}</h2>
      <table class="av-table"><thead><tr><th>${esc(tr("players"))}</th>${[1, 2, 3, 4, 5].map((i) => `<th>${esc(tr("rulesQ"))}${i}</th>`).join("")}<th>${esc(tr("sideGood"))}/${esc(tr("sideEvil"))}</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="hint">${esc(tr("rulesStar"))}</p>
      <p class="hint">${esc(tr("rulesBasic"))}</p>
    </section>`;
  }

  // The private screens shown while one player holds the phone.
  function modalHtml() {
    if (ui.reveal != null) {
      const i = ui.reveal;
      if (ui.step === "hand") {
        return `<div class="ww-modal av-private" data-modal-bg><div class="ww-card ww-center">
          <p class="big">${esc(tr("handTo", { s: sName(i) }))}</p>
          <p class="hint">${esc(tr("handHint"))}</p>
          <div class="ww-btns"><button class="ww-b" type="button" data-act="showRole">${esc(tr("iAm", { s: sName(i) }))}</button></div>
          <div class="ww-btns"><button class="ww-b sec" type="button" data-act="closeModal">${esc(tr("cancel"))}</button></div>
        </div></div>`;
      }
      const r = roleOf(i);
      const good = ROLES[r].team === "good";
      return `<div class="ww-modal av-private"><div class="ww-card ww-center av-role ${good ? "is-good" : "is-evil"}">
        <p class="hint">${esc(sName(i))} · ${esc(tr("youAre"))}</p>
        <p class="av-role-icon">${ROLES[r].icon}</p>
        <p class="big">${esc(roleName(r))}</p>
        <p class="${r === "hunzi" ? "" : good ? "av-good" : "bad"}"><b>${esc(r === "hunzi" ? tr("hunziSide") : tr(good ? "sideGood" : "sideEvil"))}</b></p>
        <p>${esc(tr("ab_" + r))}</p>
        ${knowledge(i).map((k) => `<p class="av-know">${esc(k)}</p>`).join("")}
        ${r === "hunzi" ? `<div class="av-follow">${seatGrid((k) => ({ cls: S.seats[i].follow === k ? "sel" : "", attrs: `data-tap="follow" data-seat="${k}"`, disabled: k === i }))}</div>
          ${S.seats[i].follow != null ? `<p class="av-know">${esc(tr("hunziKnow", { s: sName(S.seats[i].follow) }))}</p>` : ""}` : ""}
        <div class="ww-btns"><button class="ww-b" type="button" data-act="doneRole"${r === "hunzi" && S.seats[i].follow == null ? " disabled" : ""}>${esc(tr("doneHide"))}</button></div>
      </div></div>`;
    }
    if (S.phase === "mission" && ui.step === "choose" && S.mission && S.mission.cards.length < S.mission.order.length) {
      const who = S.mission.order[S.mission.cards.length];
      const hz = roleOf(who) === "hunzi";
      const good = sideOf(who) === "good" && !hz;
      return `<div class="ww-modal av-private"><div class="ww-card ww-center">
        <p class="big">${esc(tr("mChoose", { s: sName(who) }))}</p>
        <div class="ww-btns av-pick">
          <button class="ww-b green" type="button" data-act="mCard" data-args="1">${esc(tr("mSuccess"))}</button>
          <button class="ww-b red" type="button" data-act="mCard" data-args="0"${good ? " disabled" : ""}>${esc(tr("mFail"))}</button>
        </div>
        ${good ? `<p class="hint">${esc(tr("mGoodOnly"))}</p>` : hz ? `<p class="hint">${esc(tr("hunziCard"))}</p>` : ""}
      </div></div>`;
    }
    if (S.phase === "mission" && ui.step === "recorded") {
      return `<div class="ww-modal av-private"><div class="ww-card ww-center">
        <p class="big">✓</p><p>${esc(tr("mDone"))}</p>
        <div class="ww-btns"><button class="ww-b" type="button" data-act="closeModal">${esc(tr("mNext"))}</button></div>
      </div></div>`;
    }
    if (S.phase === "lady" && ui.step === "ladyHand" && S.pick != null) {
      return `<div class="ww-modal av-private" data-modal-bg><div class="ww-card ww-center">
        <p class="big">${esc(tr("ladyHand", { s: sName(S.lady.holder) }))}</p>
        <p class="hint">${esc(tr("handHint"))}</p>
        <div class="ww-btns"><button class="ww-b" type="button" data-act="ladyShow">${esc(tr("ladyIAm", { s: sName(S.lady.holder) }))}</button></div>
      </div></div>`;
    }
    if (S.phase === "lady" && ui.step === "ladyShow" && S.pick != null) {
      const good = sideOf(S.pick) === "good";
      return `<div class="ww-modal av-private"><div class="ww-card ww-center av-role ${good ? "is-good" : "is-evil"}">
        <p class="hint">${esc(tr("ladyResult", { t: sName(S.pick) }))}</p>
        <p class="big ${good ? "av-good" : "bad"}">${esc(tr(good ? "sideGood" : "sideEvil"))}</p>
        <div class="ww-btns"><button class="ww-b" type="button" data-act="ladyDone">${esc(tr("ladyDone", { t: sName(S.pick) }))}</button></div>
      </div></div>`;
    }
    if (S.phase === "mission" && S.mission && ui.step === "sword") {
      const m = S.mission, h = S.sword;
      if (ui.swordSaw != null) {
        const t = ui.swordSaw, was = ui.swordWas;
        return `<div class="ww-modal av-private"><div class="ww-card ww-center">
          <p class="big">🗡️</p>
          <p>${esc(tr("mSwordSaw", { s: sName(t), c: tr(was ? "mSuccess" : "mFail") }))}</p>
          <div class="ww-btns"><button class="ww-b" type="button" data-act="swordDone">${esc(tr("mSwordDone"))}</button></div>
        </div></div>`;
      }
      return `<div class="ww-modal av-private"><div class="ww-card ww-center">
        <p class="big">${esc(tr("mSwordTitle", { s: sName(h) }))}</p>
        ${seatGrid((i) => ({ cls: S.pick === i ? "sel" : m.order.includes(i) ? "" : "dim", attrs: `data-tap="pick" data-seat="${i}"`, disabled: !m.order.includes(i) || i === h, tag: i === h ? "🗡️" : "" }))}
        <div class="ww-btns">
          <button class="ww-b gold" type="button" data-act="swordFlip"${S.pick == null ? " disabled" : ""}>${esc(S.pick == null ? tr("excalPickFirst") : tr("excalPick", { s: sName(S.pick) }))}</button>
          <button class="ww-b sec" type="button" data-act="swordSkip">${esc(tr("excalSkip"))}</button>
        </div>
      </div></div>`;
    }
    if (ui.lancePop != null && S.lance) {
      const x = S.lance.log.find((e) => e.quest === ui.lancePop);
      if (x) {
        return `<div class="ww-modal"><div class="ww-card av-lancepop">
          <h2>⚜️ ${esc(tr("lanceFlipped", { q: x.quest + 1 }))}</h2>
          <div class="av-flip ${x.swap ? "swap" : "none"}"><div class="av-flip-in"><div class="av-flip-back">🂠</div><div class="av-flip-front">${x.swap ? "🔄" : "➖"}<small>${esc(tr(x.swap ? "lanceCardSwap" : "lanceCardNone"))}</small></div></div></div>
          <p class="av-lc-res">${esc(tr(x.swap ? "lanceSwap" : "lanceNone"))}</p>
          ${x.swap ? `<p class="hint">${esc(tr("lanceSwapHint"))}</p>` : ""}
          <div class="ww-btns"><button class="ww-b" type="button" data-act="lanceOk">${esc(tr("lanceOk"))}</button></div>
        </div></div>`;
      }
    }
    return "";
  }

  // ---------- actions ----------
  const actions = {
    // A preset sets the player count and the roles; 自定义 keeps them and lets the judge change both.
    board: (id) => {
      const b = PRESETS.find((x) => x.id === id);
      S.cfg = b ? { ...S.cfg, board: b.id, n: b.size, roles: [...b.roles] } : { ...S.cfg, board: "", n: Math.min(12, Math.max(5, S.cfg.n)) };
      save();
      render();
    },
    setN: (k) => {
      S.cfg = { ...S.cfg, board: "", n: Number(k) };
      save();
      render();
    },
    sw: (key) => {
      if (key === "openVotes") S.cfg.openVotes = S.cfg.openVotes === false;
      else if (["lady", "excal", "randomLeader"].includes(key)) S.cfg[key] = !S.cfg[key];
      save();
      render();
    },
    force: (f) => {
      if (FORCE.includes(f)) S.cfg.force = f;
      save();
      render();
    },
    togRole: (r) => {
      const roles = S.cfg.roles;
      const i = roles.indexOf(r);
      i >= 0 ? roles.splice(i, 1) : roles.push(r);
      save();
      render();
    },

    setMission: (v) => {
      S.cfg.mission = v === "cards" ? "cards" : "phone";
      save();
      render();
    },
    deal,
    start: () => {
      const hz = S.seats.findIndex((x) => x.role === "hunzi" && x.follow == null);
      if (hz >= 0) return alert(tr("hunziNeed"));
      const left = S.viewed.filter((v) => !v).length;
      if (left && !confirm(tr("startNotAll", { n: left }))) return;
      commit(() => {
        S.phase = "team";
        log(tr("lgLeader", { s: sName(S.leader) }));
      });
    },
    showRole: () => {
      ui.step = "role";
      render();
    },
    doneRole: () => {
      const i = ui.reveal;
      ui.reveal = null;
      ui.step = "";
      S.viewed[i] = true;
      save();
      render();
    },
    closeModal: () => {
      ui.reveal = null;
      ui.step = "";
      render();
    },
    submitTeam: () => {
      if (S.team.length !== teamSize()) return;
      commit(() => {
        log(tr("lgTeam", { q: S.quest + 1, l: sName(S.leader), list: list([...S.team].sort((a, b) => a - b)) }));
        S.votes = {};
        if (forced()) {
          // 直接发车: no vote; a game-wide count starts again
          log(tr("lgForce"));
          if (forceInfo().game) S.grejects = 0;
          launch();
        } else S.phase = "vote";
      });
    },
    excalGive: () => {
      if (S.pick == null) return;
      const t = S.pick;
      commit(() => {
        log(tr("lgSwordGive", { l: sName(S.leader), s: sName(t) }));
        S.sword = t;
        S.pick = null;
        toMission();
      });
    },
    swordOpen: () => {
      S.pick = null;
      ui.swordSaw = null;
      ui.step = "sword";
      render();
    },
    swordFlip: () => {
      if (S.pick == null) return;
      const t = S.pick, m = S.mission, k = m.order.indexOf(t);
      ui.swordWas = m.cards[k];
      ui.swordSaw = t;
      commit(() => {
        m.cards[k] = !m.cards[k];
        m.excal = true;
        log(tr("lgSwordUse", { h: sName(S.sword), t: sName(t) }));
        S.pick = null;
      });
    },
    swordSkip: () => {
      ui.step = "";
      commit(() => {
        S.mission.excal = true;
        log(tr("lgSwordSkip", { h: sName(S.sword) }));
        S.pick = null;
      });
    },
    swordDone: () => {
      ui.step = "";
      ui.swordSaw = null;
      render();
    },
    setSwordT: (v) => {
      ui.swordT = Number(v);
      render();
    },
    lanceOk: () => {
      ui.lancePop = null;
      render();
    },
    allVote: (v) => {
      S.seats.forEach((_, i) => (S.votes[i] = v === "1"));
      save();
      render();
    },
    countVotes: () => {
      if (Object.keys(S.votes).length === n()) finishVote();
    },
    setFails: (f) => {
      ui.fails = Number(f);
      render();
    },
    confirmFails: () => {
      if (ui.fails == null) return;
      const f = ui.fails;
      ui.fails = null;
      if (S.sword != null) {
        const t = ui.swordT ?? -1;
        log(t >= 0 ? tr("lgSwordUse", { h: sName(S.sword), t: sName(t) }) : tr("lgSwordSkip", { h: sName(S.sword) }));
      }
      ui.swordT = null;
      questResult(f);
    },
    mOpen: () => {
      ui.step = "choose";
      render();
    },
    mCard: (v) => {
      const m = S.mission;
      const who = m.order[m.cards.length];
      const card = v === "1" || sideOf(who) === "good"; // good can only succeed (a 混子's fail counts as success if they follow good)
      commit(() => m.cards.push(card));
      ui.step = "recorded";
      render();
    },
    mReveal: () => commit(() => (S.mission.shown = shuffle(S.mission.cards))),
    questDone: () => questResult(S.mission.shown.filter((c) => !c).length),
    ladyOpen: () => {
      if (S.pick == null) return;
      ui.step = "ladyHand";
      render();
    },
    ladyShow: () => {
      ui.step = "ladyShow";
      render();
    },
    ladyDone: () => {
      const t = S.pick;
      ui.step = "";
      commit(() => {
        log(tr("lgLady", { h: sName(S.lady.holder), t: sName(t) }));
        S.lady.used.push(S.lady.holder);
        S.lady.holder = t;
        S.pick = null;
        S.phase = "team";
      });
    },
    assassinate: () => {
      if (S.pick == null) return;
      const t = S.pick;
      commit(() => {
        log(tr("lgAss", { s: sName(t) }));
        if (roleOf(t) === "merlin") over("evil", tr("rsnAssHit", { s: sName(t) }));
        else over("good", tr("rsn3ok") + " " + tr("rsn3okAss", { s: sName(t) }));
      });
    },
    again: () => deal(),
    toSetup: () => commit(() => (S = fresh(S.cfg))),
    restart: () => {
      if (!confirm(tr("newGameConfirm"))) return;
      commit(() => (S = fresh(S.cfg)));
    },
  };
  const taps = {
    reveal: (i) => {
      ui.reveal = i;
      ui.step = "hand";
      render();
    },
    team: (i) => {
      const t = S.team, k = t.indexOf(i);
      if (k >= 0) t.splice(k, 1);
      else if (t.length < teamSize()) t.push(i);
      save();
      render();
    },
    vote: (i) => {
      const v = S.votes[i];
      if (v === undefined) S.votes[i] = true;
      else if (v === true) S.votes[i] = false;
      else delete S.votes[i];
      save();
      render();
    },
    pick: (i) => {
      S.pick = S.pick === i ? null : i;
      save();
      render();
    },
    // 混子, while looking at their role: whom they follow (secret, so it isn't logged)
    follow: (i) => {
      if (ui.reveal == null || i === ui.reveal) return;
      S.seats[ui.reveal].follow = i;
      save();
      render();
    },
  };
  document.addEventListener("click", (e) => {
    if (e.target.matches && e.target.matches("[data-modal-bg]")) return actions.closeModal();
    const t = e.target.closest("[data-tap]");
    if (t && !t.disabled && taps[t.dataset.tap]) return taps[t.dataset.tap](Number(t.dataset.seat));
    const tb = e.target.closest("[data-tab]");
    if (tb) {
      ui.tab = tb.dataset.tab;
      return render();
    }
    const b = e.target.closest("[data-act]");
    if (b && !b.disabled && actions[b.dataset.act]) actions[b.dataset.act](b.dataset.args ?? "");
  });
  document.addEventListener("input", (e) => {
    if (e.target.dataset && e.target.dataset.name != null) {
      S.cfg.names[Number(e.target.dataset.name)] = e.target.value.slice(0, 12);
      save(); // no re-render while typing
    }
  });

  // ---------- start ----------
  const back = `index.html#/game/${encodeURIComponent(GAME_ID)}`;
  $("av-back").href = back;
  $("av-home").href = back;
  $("lang-toggle").addEventListener("click", () => HVI18n.toggle());
  $("av-undo").addEventListener("click", undo);
  if (!S.cfg || !TEAM[S.cfg.n]) S = fresh();
  S.cfg = { ...freshCfg(), board: "", ...S.cfg };
  if (window.HVI18n) HVI18n.onChange(render);
  render();
})();
