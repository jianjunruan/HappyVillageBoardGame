// Avalon rooms (avalon-room.html, 阿瓦隆开房): an online game where everyone plays on their own phone, signed in to
// their own account, like the WeChat mini program 我的派在哪.
//   • The host opens a room (4-digit room number), picks the special roles and the Lady of the Lake; the others join
//     with the number or the shared link (5–10 players). The host can change the seat order and remove players.
//   • The server (avalon_room_* in supabase/schema.sql) deals the roles and only ever tells each player their own role
//     and what it knows; votes and quest cards stay secret until everyone has voted / played.
//   • Each leader picks the team on their phone, everyone approves / rejects, the team plays success / fail, the Lady
//     of the Lake after quests 2–4, and when good wins 3 quests the Assassin names Merlin.
//   • When the game ends the server saves it as a game record (score.html?game=avalon): names, roles, sides, winner.
//   • Admins can add simulated players (模拟玩家) and play all their moves: a bar at the top switches whose eyes the
//     page shows (always after a confirm dialog, since it shows that player's role); games with them aren't saved.
// The page asks the server for the room every 2 seconds while it is open.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const lang = () => (window.HVI18n && HVI18n.lang === "en" ? "en" : "zh");
  const NAME_KEY = "hv-av-room-name";
  const ROOM_KEY = "hv-av-room";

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
  const EVIL_COUNT = { 2: 1, 3: 1, 4: 1, 5: 2, 6: 2, 7: 3, 8: 3, 9: 3, 10: 4, 11: 4, 12: 5 };
  // 预设配置: one tap sets the roles for a player count (other seats are 忠臣 / 爪牙). 自定义: pick roles yourself.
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
  const FORCE = ["round3", "round5", "game5", "game7"];
  const DEFAULT_SETTINGS = { roles: MPM, lady: false, excal: false, board: "p5", size: 5, openVotes: true, prefs: false, randomLeader: false, force: "round3" };

  const STR = {
    zh: {
      title: "阿瓦隆开房",
      back: "← 返回桌游",
      toggle: "EN",
      toggleLabel: "Switch to English",
      signIn: "开房需要每个人用自己的账号登录。",
      signInBtn: "👤 登录 / 注册",
      intro: "每个人用自己的手机和账号加入同一个房间：系统发身份，每人只看到自己的身份；组队、投票、出任务牌都在自己手机上完成。",
      yourName: "你的名字（显示给同房间的人）",
      create: "🏰 创建房间",
      join: "🚪 加入房间",
      code: "房间号（4 位数字）",
      needName: "请填名字。",
      needCode: "请输入 4 位房间号。",
      rejoin: "回到房间 {code}",
      loading: "加载中…",
      gone: "房间 {code} 不存在或已经关闭。",
      home: "返回",
      room: "房间号",
      share: "📋 复制邀请链接",
      copied: "✓ 已复制，发到群里，大家点开就能加入",
      shareText: "来玩阿瓦隆！房间号 {code}：{url}",
      players: "玩家 {n} 人（5–12 人才能开始）",
      sides: "好人 {g} · 坏人 {e}",
      you: "我",
      host: "房主",
      up: "↑",
      down: "↓",
      kick: "移出",
      kickAsk: "把 {name} 移出房间？",
      leave: "离开房间",
      leaveAsk: "离开这个房间？",
      close: "关闭房间",
      closeAsk: "关闭房间？所有人都会被移出。",
      roles: "特殊角色（房主设置）",
      rolesHint: "其余好人是亚瑟的忠臣，其余坏人是莫德雷德的爪牙。选梅林会自动加上刺客。",
      lady: "湖中仙女",
      ladyOn: "🌊 用湖中仙女",
      ladyOff: "不用",
      excal: "石中剑",
      excalOn: "🗡️ 用石中剑",
      excalHint: "每次车队出发前，队长把石中剑交给队伍里的另一名队员；大家出完任务牌后，持剑的人可以选一名其他队员翻转他的牌（成功↔失败），只有持剑的人看到那张牌原来是什么。谁对谁用了剑大家都看得到。",
      boards: "预设配置",
      boardsHint: "点一个预设就按人数配好角色（其余是忠臣 / 爪牙）；「自定义」可以自己选角色，人数不限 5–12。",
      sizeOf: "{n}人",
      tag_test: "测试",
      tag_hunzi: "混子",
      tag_oberon: "奥伯伦",
      tag_lancelot: "兰斯",
      custom: "自定义",
      boardRoles: "这个预设：{list}，其余是忠臣 / 爪牙",
      sizeWrong: "这个预设是 {k} 人局，现在房间里 {n} 人：凑齐人数或换一个预设。",
      boardSides: "{g} 好 {e} 坏",
      big12: "11–12 人是民间扩展：7 好人，4 / 5 坏人；任务人数 3-4-5-6-6，第 4 个任务要 2 张失败。",
      test2: "2人测试：1 好 1 坏，任务人数 1-2-1-2-2，不存入游戏记录。",
      sw_lady: "湖中仙女",
      swSub_lady: "仙女可查验玩家阵营",
      sw_excal: "石中剑（王者之剑）",
      swSub_excal: "队伍通过后由队长分配",
      sw_openVotes: "开启明票",
      swSub_openVotes: "公开每个人投了赞成还是反对；关掉只公布票数",
      sw_prefs: "开放身份偏好",
      swSub_prefs: "玩家可以选想当好人还是坏人，发身份时尽量照顾",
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
      prefTitle: "我的身份偏好",
      pref_any: "随便",
      pref_good: "想当好人",
      pref_evil: "想当坏人",
      prefHint: "房主开放了身份偏好：发身份时尽量照顾，但不保证。",
      ladyHint: "第 2、3、4 个任务后，拿湖中仙女的人查验一名玩家的阵营，然后把湖中仙女交给他。",
      tooMany: "特殊角色太多：{n} 人局只有 {g} 个好人、{e} 个坏人。",
      start: "▶︎ 开始游戏（发身份）",
      waitHost: "等房主开始游戏…",
      notIn: "你还没加入这个房间。",
      joinThis: "🚪 加入",
      started: "游戏已经开始，不能再加入。",
      phLobby: "等人中",
      phQuest: "第 {n} 个任务",
      phOver: "游戏结束",
      tabGame: "游戏",
      tabLog: "记录",
      myRole: "🎭 我的身份",
      tapShow: "👆 点这里查看身份（别让别人看到）",
      tapHide: "🙈 点这里隐藏",
      youAre: "你是 {icon} {role}",
      teamGood: "好人阵营",
      teamFollow: "阵营跟着你混的人走",
      teamEvil: "坏人阵营",
      seeEvil: "你看到的坏人：{list}",
      seeEvilNone: "你没看到坏人。",
      mordredHidden: "（莫德雷德不会被你看到）",
      seeMerlin: "梅林在这两人中（另一个是莫甘娜）：{list}",
      seeMerlin1: "梅林是：{list}",
      seeMates: "你的坏人同伴：{list}",
      seeMatesNone: "你没有看到坏人同伴。",
      oberonExists: "奥伯伦也是坏人，但你们互相不认识。",
      oberonAlone: "你是坏人，但不认识其他坏人，他们也不认识你。",
      seeNothing: "你没有额外信息。",
      ladySaw: "🌊 湖中仙女查验：{seat} 是{team}",
      excalSaw: "🗡️ 第 {q} 个任务你用石中剑翻了 {seat} 的牌：他原来出的是「{card}」",
      good: "好人",
      evil: "坏人",
      questTrack: "任务",
      rejectTrack: "否决",
      leader: "队长",
      ladyHolder: "湖中仙女：{s}",
      needTwo: "需要 2 张失败才失败",
      needTwoShort: "需要2张失败",
      questN: "任务{n}",
      attemptTrack: "组队次数记录",
      attemptTrackGame: "全局组队次数记录",
      attemptNow: "现在是第几次组队",
      pickTeam: "你是队长：选 {n} 名队员（可以选自己）",
      picked: "已选 {k}/{n}",
      proposeDraft: "✅ 就用这辆提前车，发起投票",
      draftSend: "🚗 先发提前车（大家讨论）",
      proposeChanged: "✅ 用改好的队伍，直接发起投票",
      prevKept: "已帮你选好上一辆车（{s} 的队伍），可以直接发提前车，也可以先改。",
      draftHint: "先发提前车让大家讨论，发了之后才会出现「发起投票」。之后不用改就直接发起投票；要改就点人修改，改完直接发起投票。",
      draftNow: "已发的提前车（第 {n} 版）：{list}",
      draftChanged: "· 你改过了，发起投票时用改好的队伍",
      draftTitle: "提前车（第 {n} 版）· 讨论中",
      draftOthers: "这是 👑 {s} 先给大家看的队伍，还不是投票。队长可能还会改，发起投票后才投票。",
      rejectsN: "已否决 {n} 次",
      st_team: "👑 队长选人",
      st_draft: "🚗 提前车",
      st_vote: "🗳️ 正式投票",
      st_quest: "⚔️ 执行任务",
      st_excalGive: "🗡️ 交石中剑",
      st_excalUse: "🗡️ 石中剑",
      st_lady: "🌊 湖中仙女",
      st_assassin: "🗡️ 刺杀梅林",
      stSub_team: "{s} 正在选队员",
      st_force: "🚀 直接发车",
      stSub_force: "否决次数到了（{rule}）：{s} 选好人直接做任务，不用提前车、不用投票",
      forceTitle: "🚀 直接发车：选 {n} 名队员",
      forceHint: "否决次数到了（{rule}），这一车不用发提前车，也不用投票，选好人就直接出发做任务。",
      forceGo: "🚀 直接出发做任务",
      forceWait: "否决次数到了（{rule}）：等待 👑 {s} 直接选 {n} 人出发，不用投票…",
      forceTag: "🚀 直接发车",
      forceLine: "这一车不投票（否决次数到了）",
      stSub_draft: "{s} 发了提前车，大家讨论中（还不是投票）",
      stSub_vote: "所有人投赞成或反对，投完才公开",
      stSub_quest: "队员暗出任务牌",
      stSub_excalGive: "{s} 把石中剑交给一名其他队员",
      stSub_excalUse: "任务牌都出完了：{s} 决定要不要用石中剑翻一张牌",
      excalGiveNow: "车队出发！把 🗡️ 石中剑交给一名其他队员（不能给自己）",
      excalGiveWait: "等待 👑 {s} 把石中剑交给一名队员…",
      excalUseNow: "任务牌都出完了。你拿着 🗡️ 石中剑：可以选一名其他队员，翻转他的牌（成功↔失败），只有你会看到原来是什么。",
      excalUseWait: "任务牌都出完了，等待 🗡️ {s} 决定要不要用石中剑…",
      excalPick: "🗡️ 翻 {s} 的牌",
      excalSkip: "不用石中剑",
      excalPickFirst: "先点一名队员，或者选「不用石中剑」。",
      swordHolder: "🗡️ 石中剑：{s}",
      stSub_lady: "{s} 正在查验一名玩家的阵营",
      stSub_assassin: "刺客正在找出梅林",
      logDrafts: "（提前车 {n} 版）",
      waitTeam: "等待 👑 {s} 选队员（{n} 人）…",
      team: "队伍：{list}",
      voteNow: "你同意这个队伍出任务吗？（全部人投完才公开）",
      approve: "👍 赞成",
      reject: "👎 反对",
      yourVote: "你已投：{v}（已确认，不能修改）",
      voteAskTitle: "确认投「{v}」？",
      voteAskBody: "{s} 对队伍 {team} 投票。确认后不能修改。",
      voteAskYes: "确认{v}",
      cardAskTitle: "确认出「{v}」？",
      cardAskBody: "{s} 在第 {q} 个任务出牌。确认后不能修改。",
      yourCard: "你已出：{v}（已确认，不能修改）",
      votedN: "已投票 {k}/{n}",
      questNow: "你在队伍里：选择任务牌（只有你自己看到）",
      success: "✅ 成功",
      fail: "❌ 失败",
      goodOnly: "好人只能出成功。",
      played: "你已出牌，等其他队员…",
      waitQuest: "队伍正在出任务牌：{k}/{n}",
      ladyNow: "你拿着湖中仙女：选一名玩家查验阵营",
      waitLady: "等待 🌊 {s} 用湖中仙女查验…",
      assassinNow: "好人完成了 3 个任务！你是刺客：选出你认为是梅林的人",
      waitAssassin: "好人完成了 3 个任务。等待刺客找出梅林…（坏人可以公开讨论）",
      lastVote: "上一次投票：{who} 的队伍 {team}",
      passed: "通过",
      rejected: "否决",
      yesList: "赞成：{list}",
      noList: "反对：{list}",
      yesRow: "👍 赞成 {n}",
      noRow: "👎 反对 {n}",
      carOk: "✅ 通过",
      carNo: "❌ 否决",
      lastQuest: "第 {q} 个任务：{res}（{f} 张失败）",
      qOk: "成功",
      qBad: "失败",
      winGood: "🛡️ 好人胜利",
      winEvil: "😈 坏人胜利",
      why_quests: "完成了 3 个任务",
      why_rejects: "连续 5 次组队被否决",
      why_merlinKilled: "刺客找到了梅林（{s}）",
      why_merlinSafe: "刺客刺杀 {s} 失败，梅林安全",
      evilWhyQuests: "3 个任务失败",
      allRoles: "全部身份",
      bot: "模拟",
      addBot: "🤖 添加模拟玩家",
      botHint: "管理员可以加模拟玩家凑人数或试玩：他们的所有操作都由你来点，游戏中在上方切换视角。有模拟玩家的对局不存入游戏记录。",
      asTitle: "管理员视角（模拟玩家的操作由你来点）",
      asSelf: "我自己 {s}",
      asNow: "正在以 {s} 的视角操作",
      asTodo: "⏳ = 现在轮到这个模拟玩家操作",
      askTitle: "切换到「{s}」的视角？",
      askBody: "切换后会显示这个模拟玩家的身份和他能看到的信息，你的操作都算他的。请确认旁边没有其他玩家在看你的屏幕。",
      askBodySelf: "切换回你自己的视角，显示你自己的身份，操作都算你的。",
      askNo: "取消",
      askYes: "确认切换",
      recBots: "这一局有模拟玩家，不存入游戏记录。",
      recSaved: "✓ 已自动存入游戏记录 · 查看 →",
      recFailed: "这一局没能存入游戏记录（可能刚才保存的记录太多），可以去游戏记录页手动补记。",
      again: "🔁 再来一局（同一批人）",
      waitAgain: "等房主开始下一局…",
      logEmpty: "还没有记录。",
      logVote: "第 {q} 个任务 · 👑 {s} 组队 {team}",
      logQuest: "📜 第 {q} 个任务{res}：{f} 张失败",
      logLady: "🌊 {a} 用湖中仙女查验了 {b}",
      logExcal: "🗡️ {a} 用石中剑翻了 {b} 的牌",
      logExcalNo: "🗡️ {a} 拿着石中剑，没有用",
      seat: "{n}号",
      none: "无",
      errNet: "网络出错：{msg}",
      e_HVA01: "请先登录。",
      e_HVA02: "名字要 1–20 个字。",
      e_HVA03: "刚才开房的人太多，请一分钟后再试。",
      e_HVA04: "没有这个房间。",
      e_HVA05: "游戏已经开始或已经结束，现在不能这样做。",
      e_HVA06: "房间满了（最多 12 人）。",
      e_HVA07: "只有房主能这样做。",
      e_HVA09: "要 5–12 人才能开始。",
      e_HVA10: "特殊角色太多了。",
      e_HVA11: "你不在这个房间里。",
      e_HVA12: "还没轮到你。",
      e_HVA13: "队员人数不对。",
      e_HVA14: "你已经出过牌了。",
      e_HVA15: "请选别人。",
      e_HVA17: "只有管理员可以操作模拟玩家。",
      e_HVA19: "你已经投过票了，不能修改。",
      e_HVA20: "要先发提前车，才能发起投票。",
      e_HVA21: "这个预设的人数和房间人数不一样。",
      e_HVA22: "这个座位已经有人了，换一个空位吧。",
      emptyShort: "空位",
      allYes: "⚡ 测试：一键通过（{n} 票赞成）",
      allYesHint: "只有管理员看得到：所有还没投票的模拟玩家（还有你自己，如果你坐在桌上）一起投赞成。真人玩家仍要自己投。",
      allYesAsk: "让 {n} 个还没投票的（模拟玩家和你自己）全部投赞成？",
      emptyMoveShort: "换到这",
      botHereShort: "加模拟",
      seatedMid: "已入座",
      tableHint: "点空位入座；点自己（🙋）可以站起来回观众席。",
      tableHintHost: "点空位入座；点自己（🙋）站起来；点别人可以请他回观众席（模拟玩家会被移出）。⭐ 是房主。",
      botModeOff: "🤖 点空位加模拟玩家",
      botModeOn: "🤖 加模拟玩家中（点这里结束）",
      standAsk: "站起来回到观众席？",
      kickWatchAsk: "请 {name} 回观众席？",
      seatsTitle: "座位（{k}/{n}）",
      emptySeat: "空位 · 点击入座",
      emptyMove: "空位 · 换到这里",
      botHere: "在这里加模拟玩家",
      stand: "站起来",
      toWatch: "请去观众席",
      sitHint: "你在观众席：点一个空位入座，就能参加这一局。",
      sitHintIn: "你已入座。点别的空位可以换座位；点自己（🙋）站起来回到观众席。",
      sitHintOut: "你在旁观。要参加，请点一个空位（需要先登录）。",
      watchers: "👀 观众席（{n}）",
      watchersNone: "还没有观众。",
      watching: "你在旁观这一局，看得到进度和记录，看不到任何人的身份。",
      asWatch: "我自己（旁观）",
      signedOut: "不登录也可以输入房间号进去旁观；要入座或创建房间需要登录。",
      loginTitle: "登录后才能入座",
      loginBody: "旁观不用登录。要坐下参加游戏（或创建房间），请先登录；还没有账号就注册一个。登录后会回到这个房间。",
      loginIn: "登录",
      loginUp: "注册",
      st_hunzi: "🃏 混子选人",
      stSub_hunzi: "混子正在选跟谁混（大家等一下）",
      hunziNow: "你是混子：选一个人跟他混。你不会知道他的身份；他的阵营就是你的阵营，他赢你就赢。",
      hunziWait: "🃏 混子正在选跟谁混…",
      followAsk: "跟 {s} 混？确认后不能改。",
      hunziKnow: "🃏 你跟着 {s} 混：他的阵营就是你的阵营（你不知道他是哪边）。做任务时你可以出失败，如果他是好人，你的失败会算成成功。",
      hunziKnow0: "🃏 你还没选跟谁混。",
      lanceKnow: "⚜️ 从第 3 个任务起，每个任务开始前翻一张转换牌（7 张里有 2 张「换边」）；翻到换边，两个兰斯洛特交换阵营。",
      lanceKnowEvil: "⚜️ 坏兰斯洛特不和其他坏人互认。",
      lanceNow: "⚜️ 现在你在{team}。",
      lanceLeft: "⚜️ 转换牌剩 {k} 张（换边 {s} 张） · 已换边 {w} 次",
      logLance: "⚜️ 第 {q} 个任务前翻转换牌：{res}",
      lanceSwap: "换边！两个兰斯洛特交换阵营",
      lanceNone: "不换边，阵营不变",
      lanceTrack: "转换牌",
      lanceQ: "第 {q} 个任务前",
      lanceFlipped: "第 {q} 个任务开始前，翻了一张转换牌",
      lanceCardSwap: "换边",
      lanceCardNone: "不换",
      lanceSwapHint: "两个兰斯洛特交换了阵营：原来的好兰斯洛特现在是坏人，坏兰斯洛特现在是好人（出任务牌、湖中仙女、最后输赢都按新阵营）。",
      lanceOk: "知道了",
      hiddenRow: "不公开谁投了什么",
      forceMark_round3: "第 3 次直接发车",
      forceMark_round5: "第 5 次直接发车",
      forceMark_game5: "全局第 5 次直接发车",
      forceMark_game7: "全局第 7 次直接发车",
      rejectTrackGame: "全局否决",
      sideNow: "最终 {team}",
      followed: "跟 {s} 混",
      e_HVA18: "没有这个模拟玩家。",
      notSetUp: "开房功能还没开通：请管理员在 Supabase 里重新运行 supabase/schema.sql。",
    },
    en: {
      title: "Avalon rooms",
      back: "← Back to games",
      toggle: "中文",
      toggleLabel: "切换到中文",
      signIn: "Everyone signs in with their own account to play in a room.",
      signInBtn: "👤 Sign in / sign up",
      intro: "Everyone joins the same room on their own phone and account: roles are dealt and each player only sees their own; teams, votes and quest cards are all on your own phone.",
      yourName: "Your name (shown to the room)",
      create: "🏰 Create a room",
      join: "🚪 Join a room",
      code: "Room number (4 digits)",
      needName: "Please type your name.",
      needCode: "Please type the 4-digit room number.",
      rejoin: "Back to room {code}",
      loading: "Loading…",
      gone: "Room {code} doesn't exist or was closed.",
      home: "Back",
      room: "Room",
      share: "📋 Copy invite link",
      copied: "✓ Copied: send it to the group, everyone taps it to join",
      shareText: "Let's play Avalon! Room {code}: {url}",
      players: "{n} players (5–12 to start)",
      sides: "Good {g} · Evil {e}",
      you: "me",
      host: "host",
      up: "↑",
      down: "↓",
      kick: "Remove",
      kickAsk: "Remove {name} from the room?",
      leave: "Leave room",
      leaveAsk: "Leave this room?",
      close: "Close room",
      closeAsk: "Close the room? Everyone will be removed.",
      roles: "Special roles (set by the host)",
      rolesHint: "The other good players are Loyal Servants, the other evil players Minions. Merlin comes with the Assassin.",
      lady: "Lady of the Lake",
      ladyOn: "🌊 Use the Lady",
      ladyOff: "No",
      excal: "Excalibur",
      excalOn: "🗡️ Use Excalibur",
      excalHint: "When a team sets off, the leader gives Excalibur to another team member; once all cards are played its holder may flip one other member's card (success ↔ fail), and only they see what it was. Who used it on whom is public.",
      boards: "Presets",
      boardsHint: "A preset sets the roles for its player count (other seats are Loyal Servants / Minions); Custom lets you pick roles for 5–12 players.",
      sizeOf: "{n}p",
      tag_test: "test",
      tag_hunzi: "Drifter",
      tag_oberon: "Oberon",
      tag_lancelot: "Lancelot",
      custom: "Custom",
      boardRoles: "This preset: {list}; the others are Loyal Servants / Minions",
      sizeWrong: "This preset is for {k} players and the room has {n}: fill the seats or pick another preset.",
      boardSides: "{g} good, {e} evil",
      big12: "11–12 players is a fan extension: 7 good, 4 / 5 evil; quests 3-4-5-6-6, the 4th needs 2 fails.",
      test2: "2-player test: 1 good, 1 evil, quests 1-2-1-2-2, not saved as a game record.",
      sw_lady: "Lady of the Lake",
      swSub_lady: "Checks a player's side",
      sw_excal: "Excalibur",
      swSub_excal: "The leader hands it out once a team is on its way",
      sw_openVotes: "Open votes",
      swSub_openVotes: "Show who approved and who rejected; off: only the counts",
      sw_prefs: "Side preferences",
      swSub_prefs: "Players may ask to be good or evil; dealing tries to follow",
      sw_randomLeader: "Random first leader",
      swSub_randomLeader: "Off: seat 1 leads first",
      forceRule: "Forced team",
      force_round3: "3rd in a quest",
      force_round5: "5th in a quest",
      force_game5: "5th in the game",
      force_game7: "7th in the game",
      forceHint_round3: "After 2 rejections in a quest, the 3rd team goes without a vote.",
      forceHint_round5: "After 4 rejections in a quest, the 5th team goes without a vote.",
      forceHint_game5: "After 4 rejections in the whole game, the next team goes without a vote (then the count starts again).",
      forceHint_game7: "After 6 rejections in the whole game, the next team goes without a vote (then the count starts again).",
      prefTitle: "My side preference",
      pref_any: "Either",
      pref_good: "Good, please",
      pref_evil: "Evil, please",
      prefHint: "The host allows preferences: dealing tries to follow them, no promises.",
      ladyHint: "After quests 2, 3 and 4, whoever holds the Lady checks one player's side, then hands the Lady to them.",
      tooMany: "Too many special roles: {n} players means {g} good and {e} evil.",
      start: "▶︎ Start (deal roles)",
      waitHost: "Waiting for the host to start…",
      notIn: "You haven't joined this room.",
      joinThis: "🚪 Join",
      started: "The game has started; you can't join now.",
      phLobby: "Lobby",
      phQuest: "Quest {n}",
      phOver: "Game over",
      tabGame: "Game",
      tabLog: "Log",
      myRole: "🎭 My role",
      tapShow: "👆 Tap to see your role (don't let others see)",
      tapHide: "🙈 Tap to hide",
      youAre: "You are {icon} {role}",
      teamGood: "Good",
      teamFollow: "your side is whoever you follow",
      teamEvil: "Evil",
      seeEvil: "Evil players you see: {list}",
      seeEvilNone: "You see no evil players.",
      mordredHidden: "(Mordred is hidden from you)",
      seeMerlin: "Merlin is one of these two (the other is Morgana): {list}",
      seeMerlin1: "Merlin is: {list}",
      seeMates: "Your evil team: {list}",
      seeMatesNone: "You see no other evil players.",
      oberonExists: "Oberon is evil too, but you don't know each other.",
      oberonAlone: "You are evil but don't know the others, and they don't know you.",
      seeNothing: "You know nothing more.",
      ladySaw: "🌊 Lady of the Lake: {seat} is {team}",
      excalSaw: "🗡️ Quest {q}: you flipped {seat}'s card with Excalibur; it was \"{card}\"",
      good: "good",
      evil: "evil",
      questTrack: "Quests",
      rejectTrack: "Rejected",
      leader: "Leader",
      ladyHolder: "Lady: {s}",
      needTwo: "Fails only with 2 fail cards",
      needTwoShort: "2 fails needed",
      questN: "Quest {n}",
      attemptTrack: "Team attempts",
      attemptTrackGame: "Team attempts (game)",
      attemptNow: "This team attempt",
      pickTeam: "You lead: pick {n} players (you can pick yourself)",
      picked: "{k}/{n} picked",
      proposeDraft: "✅ Put this draft team to the vote",
      draftSend: "🚗 Show a draft team first (to discuss)",
      proposeChanged: "✅ Put the changed team straight to the vote",
      prevKept: "The last team ({s}'s) is already picked: show it as your draft as it is, or change it first.",
      draftHint: "Show a draft team first so everyone can talk it over; the vote button appears after that. Then put it to the vote as it is, or tap players to change it and put the changed team straight to the vote.",
      draftNow: "Draft shown (version {n}): {list}",
      draftChanged: "· changed: the vote uses your new picks",
      draftTitle: "Draft team (version {n}) · discussing",
      draftOthers: "👑 {s} is showing this team to talk about; it isn't the vote yet. The leader may still change it before putting it to the vote.",
      rejectsN: "{n} rejected",
      st_team: "👑 Leader picks",
      st_draft: "🚗 Draft team",
      st_vote: "🗳️ Vote",
      st_quest: "⚔️ Quest",
      st_excalGive: "🗡️ Give Excalibur",
      st_excalUse: "🗡️ Excalibur",
      st_lady: "🌊 Lady of the Lake",
      st_assassin: "🗡️ Find Merlin",
      stSub_team: "{s} is picking the team",
      st_force: "🚀 Straight to the quest",
      stSub_force: "Rejection limit reached ({rule}): {s} picks a team that goes straight to the quest, no draft, no vote",
      forceTitle: "🚀 Straight to the quest: pick {n} players",
      forceHint: "The rejection limit is reached ({rule}), so this team needs no draft and no vote: pick and it goes straight to the quest.",
      forceGo: "🚀 Go on the quest",
      forceWait: "Rejection limit reached ({rule}): waiting for 👑 {s} to pick {n} players for the quest, no vote…",
      forceTag: "🚀 No vote",
      forceLine: "No vote for this team (rejection limit reached)",
      stSub_draft: "{s} showed a draft team; talk it over (not the vote yet)",
      stSub_vote: "Everyone approves or rejects; shown once all have voted",
      stSub_quest: "The team plays quest cards in secret",
      stSub_excalGive: "{s} gives Excalibur to another team member",
      stSub_excalUse: "All cards are in: {s} decides whether to flip one with Excalibur",
      excalGiveNow: "The team sets off! Give 🗡️ Excalibur to another team member (not yourself)",
      excalGiveWait: "Waiting for 👑 {s} to give Excalibur to a team member…",
      excalUseNow: "All cards are in. You hold 🗡️ Excalibur: you may flip one other team member's card (success ↔ fail); only you see what it was.",
      excalUseWait: "All cards are in; waiting for 🗡️ {s} to decide on Excalibur…",
      excalPick: "🗡️ Flip {s}'s card",
      excalSkip: "Don't use Excalibur",
      excalPickFirst: "Tap a team member first, or choose not to use it.",
      swordHolder: "🗡️ Excalibur: {s}",
      stSub_lady: "{s} is checking a player's side",
      stSub_assassin: "The Assassin is looking for Merlin",
      logDrafts: "({n} draft versions)",
      waitTeam: "Waiting for 👑 {s} to pick {n} players…",
      team: "Team: {list}",
      voteNow: "Do you approve this team? (Shown once everyone has voted)",
      approve: "👍 Approve",
      reject: "👎 Reject",
      yourVote: "You voted: {v} (final)",
      voteAskTitle: "Vote \"{v}\"?",
      voteAskBody: "{s} votes on the team {team}. You can't change it afterwards.",
      voteAskYes: "Yes, {v}",
      cardAskTitle: "Play \"{v}\"?",
      cardAskBody: "{s} plays a card on quest {q}. You can't change it afterwards.",
      yourCard: "You played: {v} (final)",
      votedN: "{k}/{n} voted",
      questNow: "You're on the quest: play a card (only you see it)",
      success: "✅ Success",
      fail: "❌ Fail",
      goodOnly: "Good players can only play success.",
      played: "Card played, waiting for the others…",
      waitQuest: "The team is playing quest cards: {k}/{n}",
      ladyNow: "You hold the Lady of the Lake: pick a player to check",
      waitLady: "Waiting for 🌊 {s} to use the Lady of the Lake…",
      assassinNow: "Good won 3 quests! You are the Assassin: pick who you think is Merlin",
      waitAssassin: "Good won 3 quests. Waiting for the Assassin to name Merlin… (evil may talk openly)",
      lastVote: "Last vote: {who}'s team {team}",
      passed: "approved",
      rejected: "rejected",
      yesList: "Approve: {list}",
      noList: "Reject: {list}",
      yesRow: "👍 Approve {n}",
      noRow: "👎 Reject {n}",
      carOk: "✅ Approved",
      carNo: "❌ Rejected",
      lastQuest: "Quest {q}: {res} ({f} fail cards)",
      qOk: "success",
      qBad: "failed",
      winGood: "🛡️ Good wins",
      winEvil: "😈 Evil wins",
      why_quests: "3 quests succeeded",
      why_rejects: "5 teams rejected in a row",
      why_merlinKilled: "The Assassin found Merlin ({s})",
      why_merlinSafe: "The Assassin picked {s}: Merlin is safe",
      evilWhyQuests: "3 quests failed",
      allRoles: "All roles",
      bot: "sim",
      addBot: "🤖 Add a simulated player",
      botHint: "Admins can add simulated players to fill seats or try the game: you make all their moves, switching whose eyes you see through at the top during the game. Games with simulated players aren't saved to the records.",
      asTitle: "Admin view (you make the simulated players' moves)",
      asSelf: "Me {s}",
      asNow: "Playing as {s}",
      asTodo: "⏳ = this simulated player has a move to make",
      askTitle: "Switch to {s}'s eyes?",
      askBody: "This shows that simulated player's role and what they know, and your moves count as theirs. Make sure no other player can see your screen.",
      askBodySelf: "Back to your own eyes: shows your own role, and your moves count as yours.",
      askNo: "Cancel",
      askYes: "Switch",
      recBots: "This game had simulated players, so it isn't saved to the records.",
      recSaved: "✓ Saved to the game records · See them →",
      recFailed: "This game couldn't be saved to the game records (maybe too many were saved just now); you can add it by hand on the records page.",
      again: "🔁 Play again (same players)",
      waitAgain: "Waiting for the host to start the next game…",
      logEmpty: "Nothing yet.",
      logVote: "Quest {q} · 👑 {s} picked {team}",
      logQuest: "📜 Quest {q} {res}: {f} fail cards",
      logLady: "🌊 {a} checked {b} with the Lady",
      logExcal: "🗡️ {a} flipped {b}'s card with Excalibur",
      logExcalNo: "🗡️ {a} held Excalibur and didn't use it",
      seat: "#{n}",
      none: "none",
      errNet: "Network error: {msg}",
      e_HVA01: "Please sign in first.",
      e_HVA02: "Names are 1–20 characters.",
      e_HVA03: "Too many rooms opened just now; try again in a minute.",
      e_HVA04: "No such room.",
      e_HVA05: "The game has started or ended; you can't do that now.",
      e_HVA06: "The room is full (12 players).",
      e_HVA07: "Only the host can do that.",
      e_HVA09: "5–12 players are needed.",
      e_HVA10: "Too many special roles.",
      e_HVA11: "You are not in this room.",
      e_HVA12: "It's not your turn.",
      e_HVA13: "Wrong number of players on the team.",
      e_HVA14: "You've already played.",
      e_HVA15: "Please pick someone else.",
      e_HVA17: "Only admins can play simulated players.",
      e_HVA19: "You've already voted; votes can't be changed.",
      e_HVA20: "Show the team as a draft first, then put it to the vote.",
      e_HVA21: "This preset is for a different number of players than the room has.",
      e_HVA22: "Someone is already in that seat; pick an empty one.",
      emptyShort: "Empty",
      allYes: "⚡ Test: approve all ({n} votes)",
      allYesHint: "Admins only: every simulated player who hasn't voted (and you, if you're seated) approves at once. Real players still vote themselves.",
      allYesAsk: "Have the {n} who haven't voted yet (simulated players and you) all approve?",
      emptyMoveShort: "Move here",
      botHereShort: "Add bot",
      seatedMid: "Seated",
      tableHint: "Tap an empty chair to sit; tap yourself (🙋) to stand up and go back to the audience.",
      tableHintHost: "Tap an empty chair to sit; tap yourself (🙋) to stand up; tap someone else to send them back to the audience (simulated players are removed). ⭐ is the host.",
      botModeOff: "🤖 Tap chairs to add simulated players",
      botModeOn: "🤖 Adding simulated players (tap to stop)",
      standAsk: "Stand up and go back to the audience?",
      kickWatchAsk: "Send {name} back to the audience?",
      seatsTitle: "Seats ({k}/{n})",
      emptySeat: "Empty · tap to sit",
      emptyMove: "Empty · move here",
      botHere: "Add a simulated player here",
      stand: "Stand up",
      toWatch: "Send to audience",
      sitHint: "You're in the audience: tap an empty seat to play in this game.",
      sitHintIn: "You're seated. Tap another empty chair to move; tap yourself (🙋) to go back to the audience.",
      sitHintOut: "You're watching. To play, tap an empty seat (sign in first).",
      watchers: "👀 Audience ({n})",
      watchersNone: "No one is watching yet.",
      watching: "You're watching this game: you see the progress and the log, but nobody's role.",
      asWatch: "Me (watching)",
      signedOut: "You can watch a room with its number without signing in; sitting down or creating a room needs an account.",
      loginTitle: "Sign in to take a seat",
      loginBody: "Watching needs no account. To sit down and play (or create a room), sign in first, or sign up if you don't have an account. You'll come back to this room afterwards.",
      loginIn: "Sign in",
      loginUp: "Sign up",
      st_hunzi: "🃏 Drifter picks",
      stSub_hunzi: "The Drifter is choosing whom to follow (wait a moment)",
      hunziNow: "You are the Drifter: pick a player to follow. You won't learn their role; their side is your side, you win when they win.",
      hunziWait: "🃏 The Drifter is choosing whom to follow…",
      followAsk: "Follow {s}? You can't change it afterwards.",
      hunziKnow: "🃏 You follow {s}: their side is yours (you don't know which). On a quest you may play fail; if they are good it counts as success.",
      hunziKnow0: "🃏 You haven't chosen whom to follow yet.",
      lanceKnow: "⚜️ From the 3rd quest on, a loyalty card is turned before each quest (2 of the 7 say \"switch\"); on a switch the two Lancelots change sides.",
      lanceKnowEvil: "⚜️ Evil Lancelot doesn't know the other evil players, nor they him.",
      lanceNow: "⚜️ You are {team} now.",
      lanceLeft: "⚜️ Loyalty cards left: {k} ({s} switch) · switched {w} times",
      logLance: "⚜️ Loyalty card before quest {q}: {res}",
      lanceSwap: "Switch! The Lancelots change sides",
      lanceNone: "No change: sides stay the same",
      lanceTrack: "Loyalty",
      lanceQ: "Before quest {q}",
      lanceFlipped: "A loyalty card was turned before quest {q}",
      lanceCardSwap: "Switch",
      lanceCardNone: "No change",
      lanceSwapHint: "The two Lancelots have changed sides: the good one is evil now and the evil one is good (quest cards, the Lady and the result all follow the new sides).",
      lanceOk: "Got it",
      hiddenRow: "Who voted what is hidden",
      forceMark_round3: "3rd: straight to quest",
      forceMark_round5: "5th: straight to quest",
      forceMark_game5: "5th in game: straight to quest",
      forceMark_game7: "7th in game: straight to quest",
      rejectTrackGame: "Rejected (game)",
      sideNow: "ended {team}",
      followed: "followed {s}",
      e_HVA18: "No such simulated player.",
      notSetUp: "Rooms aren't set up yet: an admin needs to re-run supabase/schema.sql in Supabase.",
    },
  };
  const tr = (k, vars = {}) => String(STR[lang()][k] ?? STR.zh[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
  const roleName = (r) => (ROLES[r] ? ROLES[r][lang()] : r);
  const errText = (e) => (e && e.code && STR.zh["e_" + e.code] ? tr("e_" + e.code)
    : e && (e.code === "PGRST202" || e.status === 404) ? tr("notSetUp") : tr("errNet", { msg: (e && e.message) || e }));

  // ---------- state ----------
  const params = new URLSearchParams(location.search);
  let code = (params.get("room") || "").replace(/\D/g, "").slice(0, 4) || null;
  let V = null; // the room as the server shows it to this player
  let loaded = false;
  let msg = null; // { text, ok }
  let busy = false;
  const ui = { tab: "game", showRole: false, pick: [], pickKey: "", gone: false, as: null, ask: undefined };
  const GAME_MOVES = ["draft", "propose", "vote", "quest", "lady", "assassin", "excalGive", "excal", "follow"];
  const store = {
    get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} },
  };
  const seatName = (i) => {
    const s = V && V.seats.find((x) => x.seat === i);
    return `${tr("seat", { n: i + 1 })}${s ? " " + s.name : ""}`;
  };
  const list = (arr) => (arr && arr.length ? arr.map(seatName).join("、") : tr("none"));
  function setCode(c) {
    code = c;
    store.set(ROOM_KEY, c || "");
    const u = new URL(location.href);
    c ? u.searchParams.set("room", c) : u.searchParams.delete("room");
    history.replaceState(null, "", u);
  }

  // ---------- server ----------
  let lastWatch = 0;
  async function refresh() {
    if (!code) return;
    try {
      let v;
      try {
        v = await HVLoans.avRoomView(code, ui.as);
      } catch (e) {
        if (ui.as == null || e.code !== "HVA18") throw e;
        ui.as = null; // that simulated player was removed: back to my own eyes
        v = await HVLoans.avRoomView(code);
      }
      loaded = true;
      if (!v) {
        if (V || !ui.gone) { V = null; ui.gone = true; store.set(ROOM_KEY, ""); render(); }
        return;
      }
      ui.gone = false;
      // 观众席: a signed-in visitor who isn't seated tells the room they're watching (every 20 s or so).
      const name = store.get(NAME_KEY);
      if (HVLoans.userId && !v.me && name && Date.now() - lastWatch > 20000) {
        lastWatch = Date.now();
        HVLoans.avRoomAct(code, "watch", { name }).catch(() => {});
      }
      if (!V || v.version !== V.version || JSON.stringify(v.me) !== JSON.stringify(V.me) || JSON.stringify(v.watchers) !== JSON.stringify(V.watchers)) {
        V = v;
        if (v.me) store.set(ROOM_KEY, code);
        render();
      }
    } catch (e) {
      loaded = true;
      if (!V) { msg = { text: errText(e), ok: false }; render(); }
    }
  }
  async function act(action, args = {}) {
    if (busy) return;
    busy = true;
    msg = null;
    render();
    try {
      const v = await HVLoans.avRoomAct(code, action, GAME_MOVES.includes(action) && ui.as != null ? { ...args, as: ui.as } : args);
      V = v;
      if (v && ui.as != null && !(v.me && v.me.seat === ui.as)) ui.as = null;
      if (!v) { setCode(null); ui.gone = false; }
    } catch (e) {
      msg = { text: errText(e), ok: false };
    }
    busy = false;
    render();
  }
  let timer = null;
  function poll() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!document.hidden && !busy) await refresh();
      poll();
    }, 2000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

  // ---------- rendering ----------
  // 提前车 is a horse-drawn carriage (images/avalon/carriage.svg) wherever the text says 🚗.
  const CART = `<img class="av-cart" src="images/avalon/carriage.svg" alt="">`;
  const cart = (h) => h.replaceAll("🚗", CART);
  function render() {
    document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
    document.title = `${tr("title")} · ${lang() === "zh" ? "欢乐小镇桌游" : "Happy Village Board Games"}`;
    $("av-title").textContent = tr("title");
    $("av-back").textContent = tr("back");
    $("av-back").href = "index.html#/game/avalon";
    $("lang-toggle").textContent = tr("toggle");
    $("lang-toggle").setAttribute("aria-label", tr("toggleLabel"));
    const st = V && V.state;
    $("av-phase").innerHTML = cart(esc(!V ? "" : V.status === "lobby" ? tr("phLobby") : V.status === "over" ? tr("phOver") : tr("st_" + stageOf(st))));
    $("av-phase").className = `ww-phase${V && V.status === "playing" ? " day" : ""}`;
    const m = msg ? `<p class="${msg.ok ? "ok" : "bad"} av-msg" role="status">${esc(msg.text)}</p>` : "";
    let body;
    if (!window.HVLoans || !HVLoans.enabled) body = `<section class="ww-card"><p class="bad">${esc(tr("notSetUp"))}</p></section>`;
    else if (!code) body = startHtml();
    else if (ui.gone) body = `<section class="ww-card"><p>${esc(tr("gone", { code }))}</p><div class="ww-btns"><button class="ww-b" type="button" data-act="home">${esc(tr("home"))}</button></div></section>`;
    else if (!V || ui.switching) body = `<section class="ww-card"><p class="hint">${esc(tr("loading"))}</p></section>`;
    else if (V.status === "lobby") body = lobbyHtml();
    else {
      const tabs = `<div class="ww-tabs">${["game", "log"].map((k) => `<button type="button" data-tab="${k}" class="${ui.tab === k ? "on" : ""}">${esc(tr(k === "game" ? "tabGame" : "tabLog"))}</button>`).join("")}</div>`;
      const watch = V.me ? "" : `<section class="ww-card av-watching"><p>👀 ${esc(tr("watching"))}</p>
        <div class="ww-btns"><button class="ww-b sec" type="button" data-act="${HVLoans.userId ? "leave" : "home"}">${esc(tr("leave"))}</button></div></section>`;
      body = asBarHtml() + watch + tabs + (ui.tab === "log" ? logHtml() : gameHtml());
    }
    $("app").innerHTML = cart(m + body + (askHtml() || lancePopHtml()));
  }

  // Admins with simulated players: whose eyes the page shows. Switching always asks first (it shows that player's role).
  function asBarHtml() {
    if (!V.admin || V.status !== "playing" || !(V.bots || []).length) return "";
    const cur = ui.as;
    const self = V.self == null ? tr("asWatch") : tr("asSelf", { s: seatName(V.self) });
    const btn = (seat, label, todo) => `<button type="button" class="ww-chip${cur === seat ? " on" : ""}${todo ? " av-todo" : ""}" data-act="askAs" data-seat="${seat == null ? "" : seat}"${cur === seat ? " disabled" : ""}>${label}${todo ? " ⏳" : ""}</button>`;
    return `<section class="ww-card av-asbar${cur != null ? " is-bot" : ""}">
      <p class="hint">${esc(tr("asTitle"))}</p>
      <div class="ww-palette">${btn(null, `🙋 ${esc(self)}`, false)}${V.bots.map((b) => btn(b.seat, `🤖 ${esc(seatName(b.seat))}`, b.todo)).join("")}</div>
      ${cur != null ? `<p class="av-asnow">🤖 ${esc(tr("asNow", { s: seatName(cur) }))}</p>` : ""}
      ${V.bots.some((b) => b.todo) ? `<p class="hint">${esc(tr("asTodo"))}</p>` : ""}
    </section>`;
  }
  function askHtml() {
    if (ui.login) {
      const next = encodeURIComponent("avalon-room.html" + (code ? `?room=${code}` : ""));
      return `<div class="av-modal" role="dialog" aria-modal="true" aria-labelledby="av-login-title"><div class="ww-card">
        <h2 id="av-login-title">🔐 ${esc(tr("loginTitle"))}</h2>
        <p>${esc(tr("loginBody"))}</p>
        <div class="ww-btns"><a class="ww-b av-link" href="account.html?next=${next}">${esc(tr("loginIn"))}</a><a class="ww-b green av-link" href="account.html?mode=up&amp;next=${next}">${esc(tr("loginUp"))}</a></div>
        <div class="ww-btns"><button class="ww-b sec" type="button" data-act="loginNo">${esc(tr("askNo"))}</button></div>
      </div></div>`;
    }
    if (ui.card != null && V && V.me && V.state.phase === "quest") {
      const ok = ui.card === 1;
      return `<div class="av-modal" role="dialog" aria-modal="true" aria-labelledby="av-card-title"><div class="ww-card av-vote-ask ${ok ? "yes" : "no"}">
        <h2 id="av-card-title">${esc(tr("cardAskTitle", { v: tr(ok ? "success" : "fail") }))}</h2>
        <p>${esc(tr("cardAskBody", { s: seatName(V.me.seat), q: V.state.quest + 1 }))}</p>
        <div class="ww-btns"><button class="ww-b sec" type="button" data-act="cardNo">${esc(tr("askNo"))}</button><button class="ww-b ${ok ? "green" : "red"}" type="button" data-act="cardYes">${esc(tr("voteAskYes", { v: tr(ok ? "success" : "fail") }))}</button></div>
      </div></div>`;
    }
    if (ui.vote != null && V && V.me) {
      const yes = ui.vote === 1;
      return `<div class="av-modal" role="dialog" aria-modal="true" aria-labelledby="av-vote-title"><div class="ww-card av-vote-ask ${yes ? "yes" : "no"}">
        <h2 id="av-vote-title">${esc(tr("voteAskTitle", { v: tr(yes ? "approve" : "reject") }))}</h2>
        <p>${esc(tr("voteAskBody", { team: list(V.state.team), s: seatName(V.me.seat) }))}</p>
        <div class="ww-btns"><button class="ww-b sec" type="button" data-act="voteNo">${esc(tr("askNo"))}</button><button class="ww-b ${yes ? "green" : "red"}" type="button" data-act="voteYes">${esc(tr("voteAskYes", { v: tr(yes ? "approve" : "reject") }))}</button></div>
      </div></div>`;
    }
    if (ui.ask === undefined || !V) return "";
    const target = ui.ask == null ? (V.self == null ? tr("asWatch") : tr("asSelf", { s: seatName(V.self) })) : seatName(ui.ask);
    return `<div class="av-modal" role="dialog" aria-modal="true" aria-labelledby="av-ask-title"><div class="ww-card">
      <h2 id="av-ask-title">${esc(tr("askTitle", { s: target }))}</h2>
      <p>${esc(tr(ui.ask == null ? "askBodySelf" : "askBody"))}</p>
      <div class="ww-btns"><button class="ww-b sec" type="button" data-act="askNo">${esc(tr("askNo"))}</button><button class="ww-b purple" type="button" data-act="askYes">${esc(tr("askYes"))}</button></div>
    </div></div>`;
  }

  function signInHtml() {
    const next = "avalon-room.html" + (code ? `?room=${code}` : "");
    return `<section class="ww-card">
      <h2>${esc(tr("title"))}</h2>
      <p>${esc(tr("intro"))}</p>
      <p class="hint">${esc(tr("signIn"))}</p>
      <a class="ww-b av-link" href="account.html?next=${encodeURIComponent(next)}">${esc(tr("signInBtn"))}</a>
    </section>`;
  }
  const nameField = () =>
    `<label class="av-field"><span>${esc(tr("yourName"))}</span><input id="av-name" maxlength="20" value="${esc(store.get(NAME_KEY))}" autocomplete="nickname"></label>`;
  function startHtml() {
    const last = store.get(ROOM_KEY);
    return `<section class="ww-card">
      <h2>${esc(tr("title"))}</h2>
      <p class="hint">${esc(tr("intro"))}</p>
      ${HVLoans.userId ? nameField() : `<p class="hint">${esc(tr("signedOut"))}</p>`}
      ${last ? `<div class="ww-btns"><button class="ww-b gold" type="button" data-act="rejoin" data-code="${esc(last)}">${esc(tr("rejoin", { code: last }))}</button></div>` : ""}
      <div class="ww-btns"><button class="ww-b" type="button" data-act="create"${busy ? " disabled" : ""}>${esc(tr("create"))}</button></div>
      <hr class="ww-hr">
      <label class="av-field"><span>${esc(tr("code"))}</span><input id="av-code" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off"></label>
      <div class="ww-btns"><button class="ww-b green" type="button" data-act="joinCode"${busy ? " disabled" : ""}>${esc(tr("join"))}</button></div>
    </section>`;
  }
  function roleError(n, roles) {
    const evil = EVIL_COUNT[n];
    if (!evil) return "";
    const good = roles.filter((r) => ["merlin", "percival", "hunzi", "lancelot"].includes(r)).length;
    const bad = roles.filter((r) => ["morgana", "mordred", "oberon", "lancelot"].includes(r)).length + (roles.includes("merlin") ? 1 : 0);
    return good > n - evil || bad > evil ? tr("tooMany", { n, g: n - evil, e: evil }) : "";
  }
  function lobbyHtml() {
    const n = V.n;
    const set = V.settings || DEFAULT_SETTINGS;
    const roles = set.roles || [];
    const host = V.host;
    const err = n >= 2 ? roleError(n, (set.roles || [])) : "";
    const cap = V.cap || 12;
    const me = V.me;
    // The table: empty chairs to sit on (or, in 🤖 mode, to put a simulated player on); tap yourself to stand up,
    // the host taps someone to send them back to the audience.
    const botMode = V.admin && ui.botMode;
    const table = seatGrid((i) => {
      const s = V.seats.find((x) => x.seat === i);
      if (!s) return botMode ? { attrs: `data-act="addBot" data-seat="${i}"`, icon: "🤖", label: tr("botHereShort"), cls: "bot", disabled: busy }
        : { attrs: `data-act="sit" data-seat="${i}"`, label: tr(me ? "emptyMoveShort" : "emptyShort"), disabled: busy };
      const tag = (s.host ? "⭐" : "") + (s.bot ? "🤖" : "") + (s.self ? "🙋" : "");
      if (s.self) return { attrs: `data-act="standAsk"`, tag, disabled: busy };
      if (host || (V.admin && s.bot)) return { attrs: `data-act="kick" data-seat="${s.seat}"`, tag, disabled: busy };
      return { disabled: true, tag };
    }, cap);
    const watchers = (V.watchers || []).map((w) => `<li>${face(w.avatar, w.name)}${esc(w.name)}${w.me ? ` <small class="av-tag">${esc(tr("you"))}</small>` : ""}</li>`).join("");
    const chip = (on, a, arg, label) => `<button type="button" class="ww-chip${on ? " on" : ""}" data-act="${a}" data-arg="${esc(arg)}"${host ? "" : " disabled"}>${label}</button>`;
    const preset = PRESETS.find((b) => b.id === set.board) || null; // null: 自定义
    const size = preset ? preset.size : null;
    const okN = size ? n === size : n >= 5 && n <= 12;
    const k = size || Math.min(12, Math.max(5, n));
    const presets = PRESETS.map((b) => `<button type="button" class="av-preset${set.board === b.id ? " on" : ""}" data-act="board" data-arg="${b.id}"${host ? "" : " disabled"}>
        <b>${esc(tr("sizeOf", { n: b.size }))}</b>${b.tag ? `<small>${esc(tr("tag_" + b.tag))}</small>` : ""}</button>`).join("")
      + `<button type="button" class="av-preset custom${preset ? "" : " on"}" data-act="board" data-arg=""${host ? "" : " disabled"}><b>${esc(tr("custom"))}</b></button>`;
    const sw = (key, on) => `<button type="button" class="av-sw${on ? " on" : ""}" data-act="sw" data-arg="${key}" role="switch" aria-checked="${on}"${host ? "" : " disabled"}>
        <span class="av-sw-txt"><b>${esc(tr("sw_" + key))}</b><small>${esc(tr("swSub_" + key))}</small></span><i class="av-sw-knob"></i></button>`;
    const force = set.force || "round3";
    const roleList = (rs) => rs.flatMap((r) => r === "merlin" ? [roleName("merlin"), roleName("assassin")] : r === "lancelot" ? [roleName("lancelot_good"), roleName("lancelot_evil")] : [roleName(r)]).join("、");
    const prefOn = !!set.prefs;
    const myPref = V.me && V.me.pref ? V.me.pref : "any";
    return `<section class="ww-card av-roomcard">
      <p class="hint">${esc(tr("room"))}</p>
      <p class="av-code">${esc(V.code)}</p>
      <div class="ww-btns"><button class="ww-b sec" type="button" data-act="share">${esc(tr("share"))}</button></div>
    </section>
    <section class="ww-card">
      <h2>${esc(tr("seatsTitle", { k: n, n: cap }))}</h2>
      <p class="${me ? "hint" : "av-draftnow"}">${esc(tr(me ? "sitHintIn" : HVLoans.userId ? "sitHint" : "sitHintOut"))}</p>
      ${HVLoans.userId && !me ? nameField() : ""}
      <div class="av-seats">${table}</div>
      <p class="hint">${esc(tr(host ? "tableHintHost" : "tableHint"))}</p>
      ${V.admin ? `<div class="ww-btns"><button class="ww-b purple" type="button" data-act="addBot"${n >= cap || busy ? " disabled" : ""}>${esc(tr("addBot"))}</button>
        <button class="ww-b ${botMode ? "gold" : "sec"}" type="button" data-act="botMode" aria-pressed="${!!botMode}">${esc(tr(botMode ? "botModeOn" : "botModeOff"))}</button></div>
        <p class="hint">${esc(tr("botHint"))}</p>` : ""}
    </section>
    <section class="ww-card av-watchers">
      <h2>${esc(tr("watchers", { n: (V.watchers || []).length }))}</h2>
      ${watchers ? `<ul class="av-wlist">${watchers}</ul>` : `<p class="hint">${esc(tr("watchersNone"))}</p>`}
    </section>
    ${prefOn && V.me ? `<section class="ww-card">
      <h2>${esc(tr("prefTitle"))}</h2>
      <div class="av-seg">${["any", "good", "evil"].map((x) => `<button type="button" class="${myPref === x ? "on" : ""}" data-act="pref" data-arg="${x}"${busy ? " disabled" : ""}>${esc(tr("pref_" + x))}</button>`).join("")}</div>
      <p class="hint">${esc(tr("prefHint"))}</p>
    </section>` : ""}
    <section class="ww-card av-setup">
      <p class="hint">${esc(tr("boards"))}</p>
      <div class="av-presets">${presets}</div>
      ${preset ? `<p class="hint">${esc(tr("boardRoles", { list: roleList(preset.roles) }))} · ${esc(tr("boardSides", { g: k - EVIL_COUNT[k], e: EVIL_COUNT[k] }))}</p>`
        : `<div class="ww-palette">${OPTIONAL.map((r) => chip(roles.includes(r), "role", r, `${ROLES[r].icon} ${esc(roleName(r))}${r === "merlin" ? ` + ${ROLES.assassin.icon} ${esc(roleName("assassin"))}` : ""}`)).join("")}</div>
          <p class="hint">${esc(tr("rolesHint"))}</p>`}
      ${preset && !okN ? `<p class="bad">${esc(tr("sizeWrong", { k: size, n }))}</p>` : ""}
      ${err && okN ? `<p class="bad">${esc(err)}</p>` : ""}
      ${size === 2 ? `<p class="hint">${esc(tr("test2"))}</p>` : k >= 11 ? `<p class="hint">${esc(tr("big12"))}</p>` : ""}
      <div class="av-sws">${sw("lady", !!set.lady)}${sw("excal", !!set.excal)}${sw("openVotes", set.openVotes !== false)}${sw("prefs", prefOn)}${sw("randomLeader", !!set.randomLeader)}
        <div class="av-sw av-sw-force"><span class="av-sw-txt"><b>${esc(tr("forceRule"))}</b><small>${esc(tr("forceHint_" + force))}</small></span>
          <div class="av-seg two">${FORCE.map((f) => `<button type="button" class="${force === f ? "on" : ""}" data-act="force" data-arg="${f}"${host ? "" : " disabled"}>${esc(tr("force_" + f))}</button>`).join("")}</div></div>
      </div>
      ${host ? `<div class="ww-btns"><button class="ww-b green" type="button" data-act="start"${!okN || err || busy ? " disabled" : ""}>${esc(tr("start"))}</button></div>`
        : `<p class="av-wait">⏳ ${esc(tr("waitHost"))}</p>`}
      <div class="ww-btns">${host ? `<button class="ww-b sec" type="button" data-act="close">${esc(tr("close"))}</button>` : ""}<button class="ww-b sec" type="button" data-act="${HVLoans.userId ? "leave" : "home"}">${esc(tr("leave"))}</button></div>
    </section>`;
  }

  // The quest track, the rejection track, the leader and the Lady.
  function boardHtml() {
    const st = V.state;
    // The quest board, after the look of the game's own board: stone circles over a misty vale, a token on each
    // quest that's done, and a row of numbered circles with a pouch marking which team attempt this is.
    const q = st.sizes.map((k, i) => {
      const r = st.results[i];
      const two = i === 3 && st.twoFails;
      const cls = r ? (r.ok ? "ok" : "bad") : i === st.quest && V.status === "playing" ? "cur" : "";
      return `<div class="av-qc ${cls}">${two ? `<em>${esc(tr("needTwoShort"))}</em>` : ""}<small>${esc(tr("questN", { n: i + 1 }))}</small><b>${k}</b>${r ? `<span class="av-tok ${r.ok ? "ok" : "bad"}">${r.ok ? "✓" : "✗"}</span>` : ""}</div>`;
    }).join("");
    const fo = forceOf(st);
    const at = Math.min(fo.count, fo.limit);
    const rj = Array.from({ length: fo.limit + 1 }, (_, i) => {
      const cls = [i === fo.limit ? "force" : "", i < at ? "past" : ""].join(" ");
      return `<span class="av-ac ${cls}"><b>${i === fo.limit ? "🚀" : i + 1}</b>${i === at && V.status === "playing" ? `<span class="av-pouch" title="${esc(tr("attemptNow"))}"></span>` : ""}</span>`;
    }).join("");
    const lance = st.lance && st.lanceLeft ? `<div class="av-track av-lancetrack"><span class="av-lbl">${esc(tr("lanceTrack"))}</span>${[2, 3, 4].map((q) => {
        const x = (st.lanceLog || []).find((e) => e.quest === q);
        return `<span class="av-lc ${x ? (x.swap ? "swap" : "none") : ""}" title="${esc(tr("lanceQ", { q: q + 1 }))}"><b>${x ? (x.swap ? "🔄" : "➖") : "🂠"}</b><i>${q + 1}</i></span>`;
      }).join("")}</div>
      <p class="av-who">${esc(tr("lanceLeft", { k: st.lanceLeft.swap + st.lanceLeft.none, s: st.lanceLeft.swap, w: st.lanceSwaps || 0 }))}</p>` : "";
    return `<section class="ww-card av-board">
      <div class="av-vale">
        <div class="av-qrow">${q}</div>
        <div class="av-albl">${esc(tr(fo.game ? "attemptTrackGame" : "attemptTrack"))}</div>
        <div class="av-arow">${rj}</div>
        <div class="av-anote${forced(st) ? " on" : ""}">🚀 ${esc(tr("forceMark_" + fo.f))}</div>
      </div>
      ${lance}
      ${V.status === "playing" ? `<p class="av-who">👑 ${esc(tr("leader"))}：<b>${esc(seatName(st.leader))}</b>${st.lady != null ? ` · ${esc(tr("ladyHolder", { s: seatName(st.lady) }))}` : ""}${st.sword != null && ["quest", "excalUse"].includes(st.phase) ? ` · ${esc(tr("swordHolder", { s: seatName(st.sword) }))}` : ""}</p>` : ""}
    </section>`;
  }
  // My role: hidden until tapped, so a neighbour can't read it off the screen.
  function roleHtml() {
    const me = V.me;
    const r = me && me.role;
    if (!r) return "";
    if (!ui.showRole) return `<section class="ww-card"><button class="ww-b purple av-reveal" type="button" data-act="showRole">${esc(tr("tapShow"))}</button></section>`;
    const lance = r === "lancelot_good" || r === "lancelot_evil";
    // 兰斯洛特: the side now (after any 换边); 混子: follows someone, side unknown to them.
    const evil = lance ? (r === "lancelot_evil") === ((V.state.lanceSwaps || 0) % 2 === 0) : ROLES[r].team === "evil";
    const k = me.knows || [];
    const seats = k.map((x) => x.seat);
    const lines = [];
    const follow = (me.lady || []).find((l) => l.kind === "follow");
    if (r === "hunzi") lines.push(follow ? tr("hunziKnow", { s: seatName(follow.seat) }) : tr("hunziKnow0"));
    else if (lance) {
      lines.push(tr("lanceKnow"));
      if (r === "lancelot_evil") lines.push(tr("lanceKnowEvil"));
      if (V.state.lanceSwaps) lines.push(tr("lanceNow", { team: tr(evil ? "teamEvil" : "teamGood") }));
    } else if (r === "merlin") {
      lines.push(seats.length ? tr("seeEvil", { list: list(seats) }) : tr("seeEvilNone"));
      if ((V.settings.roles || []).includes("mordred")) lines.push(tr("mordredHidden"));
    } else if (r === "percival") lines.push(seats.length > 1 ? tr("seeMerlin", { list: list(seats) }) : seats.length ? tr("seeMerlin1", { list: list(seats) }) : tr("seeNothing"));
    else if (r === "oberon") lines.push(tr("oberonAlone"));
    else if (evil) {
      lines.push(seats.length ? tr("seeMates", { list: list(seats) }) : tr("seeMatesNone"));
      if ((V.settings.roles || []).includes("oberon")) lines.push(tr("oberonExists"));
    } else lines.push(tr("seeNothing"));
    for (const l of me.lady || []) {
      if (l.kind === "follow") continue;
      if (l.kind === "excal") lines.push(tr("excalSaw", { q: l.quest + 1, seat: seatName(l.seat), card: tr(l.card ? "success" : "fail") }));
      else lines.push(tr("ladySaw", { seat: seatName(l.seat), team: tr(l.team) }));
    }
    return `<section class="ww-card av-role ${evil ? "is-evil" : "is-good"}">
      <h2>${esc(tr("myRole"))} · ${esc(seatName(me.seat))}</h2>
      <p class="av-role-icon">${ROLES[r].icon}</p>
      <p class="big"><b>${esc(tr("youAre", { icon: "", role: roleName(r) }))}</b> <span class="${r === "hunzi" ? "" : evil ? "bad" : "av-good"}">（${esc(tr(r === "hunzi" ? "teamFollow" : evil ? "teamEvil" : "teamGood"))}）</span></p>
      ${lines.map((l) => `<p class="av-know">${esc(l)}</p>`).join("")}
      <div class="ww-btns"><button class="ww-b sec" type="button" data-act="hideRole">${esc(tr("tapHide"))}</button></div>
    </section>`;
  }
  // The seats round a table, like sitting at it: seat 1 at the top, then clockwise. The team on the table right now
  // (the leader's picks, the draft team 提前车, or the team voted on / on the quest) lights up, with a line from the
  // leader to each of them. opts(seat) → { cls, attrs, disabled, label, tag } as for buttons.
  const hue = (name) => {
    let h = 2166136261;
    for (const c of String(name)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    return (h % 24) * 15; // 24 clearly different colours
  };
  function onTable() {
    if (!V || V.status !== "playing") return [];
    const st = V.state;
    if (st.phase === "team") return V.me && st.leader === V.me.seat ? ui.pick : draftOf(st) || [];
    return ["vote", "quest", "excalGive", "excalUse"].includes(st.phase) ? st.team : [];
  }
  // Admins testing with simulated players: every simulated player (and the admin, if seated) who hasn't voted yet
  // votes 赞成 in one go.
  const allYesLeft = () => {
    if (!V || !V.admin || V.status !== "playing" || V.state.phase !== "vote") return [];
    const bots = (V.bots || []).filter((b) => b.todo).map((b) => b.seat);
    return V.self != null && !V.voted.includes(V.self) ? [null, ...bots] : bots;
  };
  function allYesHtml() {
    const left = allYesLeft();
    if (!left.length) return "";
    return `<div class="av-test"><button class="ww-b gold" type="button" data-act="allYes"${busy ? " disabled" : ""}>${esc(tr("allYes", { n: left.length }))}</button>
      <p class="hint">${esc(tr("allYesHint"))}</p></div>`;
  }
  async function allYes() {
    const left = allYesLeft();
    if (!left.length || busy || !confirm(tr("allYesAsk", { n: left.length }))) return;
    busy = true;
    msg = null;
    render();
    try {
      for (const as of left) V = await HVLoans.avRoomAct(code, "vote", as == null ? { approve: true } : { approve: true, as });
    } catch (e) {
      msg = { text: errText(e), ok: false };
    }
    busy = false;
    await refresh();
    render();
  }
  // A player's face at the table: their 头像 (profile avatar: uploaded photo or website avatar) or the first character.
  function seatFace(s) {
    const l = s.avatar && window.HVAvatar ? HVAvatar.look(s.avatar, s.name) : null;
    if (!l || l.kind === "letter") return `<span class="av-ava">${esc([...String(s.name)][0] || "?")}<i>${s.seat + 1}</i></span>`;
    return `<span class="av-ava has-pic is-${l.kind}" style="${l.style}">${l.html}<i>${s.seat + 1}</i></span>`;
  }
  const face = (avatar, name) => (window.HVAvatar ? HVAvatar.html(avatar || null, name) : "");
  // slots: how many chairs (the lobby shows every chair of the board, empty ones too); else one per player.
  function seatGrid(opts, slots = null) {
    const n = slots || V.seats.length;
    const chairs = slots ? Array.from({ length: n }, (_, i) => V.seats.find((x) => x.seat === i) || { seat: i, empty: true }) : V.seats;
    const st = V.state || {};
    const team = onTable();
    const stage = V.status === "playing" ? stageOf(st) : "";
    const pos = (i) => {
      const a = (-90 + (360 / n) * i) * (Math.PI / 180);
      return [50 + 39 * Math.cos(a), 50 + 39 * Math.sin(a)];
    };
    const lines = team.filter((i) => i !== st.leader && st.leader != null).map((i) => {
      const [x1, y1] = pos(st.leader);
      const [x2, y2] = pos(i);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
    }).join("");
    const seats = chairs.map((s) => {
      const o = opts(s.seat) || {};
      const [x, y] = pos(s.seat);
      if (s.empty) return `<button type="button" class="av-seat empty${o.cls ? " " + o.cls : ""}" style="left:${x}%;top:${y}%" ${o.attrs || ""}${o.disabled ? " disabled" : ""}>
        <span class="av-ava">${o.icon || "+"}<i>${s.seat + 1}</i></span><span class="av-nm">${esc(o.label || tr("emptyShort"))}</span></button>`;
      const lit = team.includes(s.seat) || /\bsel\b/.test(o.cls || "");
      const cls = ["av-seat", lit ? "lit" : team.length || (o.disabled && o.attrs) ? "off" : "", s.seat === st.leader && V.status === "playing" ? "lead" : "",
        (o.cls || "").replace(/\b(sel|dim)\b/g, "")].filter(Boolean).join(" ");
      const name = o.label ?? s.name;
      return `<button type="button" class="${cls}" style="left:${x}%;top:${y}%;--h:${hue(s.name)}" ${o.attrs || ""}${o.disabled ? " disabled" : ""} aria-pressed="${lit}">
        ${seatFace(s)}
        <span class="av-nm">${esc(name)}</span>${o.tag ? `<span class="av-tags">${o.tag}</span>` : ""}</button>`;
    }).join("");
    const mid = !stage && slots ? `<span class="av-mid-ic">🪑</span><span>${esc(tr("seatedMid"))}</span><b>${V.seats.length}/${n}</b>`
      : stage ? `<span class="av-mid-ic">${esc(tr("st_" + stage).split(" ")[0])}</span><span>${esc(tr("st_" + stage).split(" ").slice(1).join(" "))}</span>${team.length ? `<b>${team.length}/${st.sizes ? st.sizes[st.quest] : ""}</b>` : ""}` : "";
    return `<div class="av-table is-${stage || "none"}">
      <div class="av-felt"></div>
      <svg class="av-lines" viewBox="0 0 100 100" aria-hidden="true">${lines}</svg>
      <div class="av-mid">${mid}</div>
      ${seats}
    </div>`;
  }
  const tagsOf = (i) => {
    const st = V.state;
    return [i === st.leader && V.status === "playing" ? "👑" : "", st.lady === i && V.status === "playing" ? "🌊" : "", st.sword === i && V.status === "playing" && ["quest", "excalUse"].includes(st.phase) ? "🗡️" : "", V.me && V.me.seat === i ? "🙋" : ""].join("");
  };

  // Where the round is, in big letters: 👑 队长选人 → 🚗 提前车 → 🗳️ 正式投票 → ⚔️ 执行任务 (→ 🌊 湖中仙女 / 🗡️ 刺杀梅林).
  // A vote's result as a coloured badge, and who approved / rejected, one row each.
  const carBadge = (ok) => `<span class="av-car ${ok ? "ok" : "no"}">${esc(tr(ok ? "carOk" : "carNo"))}</span>`;
  const voteRows = (h) => h.hidden ? `<div class="av-vrows">
      <div class="av-vrow yes"><b>${esc(tr("yesRow", { n: h.yesN }))}</b><span>${esc(tr("hiddenRow"))}</span></div>
      <div class="av-vrow no"><b>${esc(tr("noRow", { n: h.noN }))}</b><span>${esc(tr("hiddenRow"))}</span></div></div>` : `<div class="av-vrows">
      <div class="av-vrow yes"><b>${esc(tr("yesRow", { n: h.yes.length }))}</b><span>${esc(list(h.yes))}</span></div>
      <div class="av-vrow no"><b>${esc(tr("noRow", { n: h.no.length }))}</b><span>${esc(list(h.no))}</span></div></div>`;
  const STAGES = ["team", "draft", "vote", "quest"];
  // The current leader's draft team (提前车), or null. A draft stays until the next quest; only the leader's own counts.
  const draftOf = (st) => (st.phase === "team" && st.draft && st.draftBy === st.leader ? st.draft : null);
  // 强制通过: the rejections that count (this quest's, or the whole game's) and the limit before a team is forced.
  const forceOf = (st) => {
    const f = st.force || "round3";
    const game = f.startsWith("game");
    return { f, game, limit: { round3: 2, round5: 4, game5: 4, game7: 6 }[f] || 2, count: (game ? st.grejects : st.rejects) || 0 };
  };
  const forced = (st) => { const x = forceOf(st); return st.phase === "team" && x.count >= x.limit; }; // 直接发车: no draft, no vote
  const stageOf = (st) => (forced(st) ? "force" : draftOf(st) ? "draft" : st.phase);
  function stageHtml() {
    if (V.status !== "playing") return "";
    const st = V.state;
    const cur = stageOf(st);
    const base = st.excal ? ["team", "draft", "vote", "excalGive", "quest", "excalUse"] : STAGES;
    const steps = cur === "force" ? ["force", ...(st.excal ? ["excalGive"] : []), "quest", ...(st.excal ? ["excalUse"] : [])] : [...(cur === "hunzi" ? ["hunzi"] : []), ...base, ...(cur === "lady" || cur === "assassin" ? [cur] : [])];
    const at = steps.indexOf(cur);
    return `<section class="av-stage is-${cur}" aria-live="polite">
      <p class="av-stage-q">${esc(tr("phQuest", { n: st.quest + 1 - (cur === "lady" ? 1 : 0) }))}${st.rejects ? ` · ${esc(tr("rejectsN", { n: st.rejects }))}` : ""}</p>
      <p class="av-stage-now">${esc(tr("st_" + cur))}</p>
      <p class="av-stage-sub">${esc(tr("stSub_" + cur, { s: seatName(cur === "lady" ? st.lady : cur === "excalUse" ? st.sword : st.leader), rule: tr("force_" + forceOf(st).f) }))}</p>
      <ol class="av-steps${steps.length > 4 ? " many" : ""}">${steps.map((k, i) => `<li class="${k === cur ? "on" : at >= 0 && i < at ? "done" : ""}">${esc(tr("st_" + k))}</li>`).join("")}</ol>
    </section>`;
  }
  function gameHtml() {
    const st = V.state;
    const me = V.me || { seat: -1, watch: true }; // 观众: no seat, no role, no moves
    const n = V.n;
    let main = "";
    if (V.status === "over") main = overHtml();
    else if (st.phase === "team") {
      const size = st.sizes[st.quest];
      if (forced(st) && st.leader === me.seat) {
        const key = `${st.quest}-${st.history.length}-${me.seat}`;
        if (ui.pickKey !== key) { ui.pickKey = key; ui.pick = []; }
        const full = ui.pick.length === size;
        main = `<section class="ww-card av-forcecard"><h2>${esc(tr("forceTitle", { n: size }))}</h2>
          <p class="av-draftnow">${esc(tr("forceHint", { rule: tr("force_" + forceOf(st).f) }))}</p>
          ${seatGrid((i) => ({ cls: ui.pick.includes(i) ? "sel" : "", attrs: `data-act="pick" data-seat="${i}"`, tag: tagsOf(i) }))}
          <p class="hint">${esc(tr("picked", { k: ui.pick.length, n: size }))}</p>
          <div class="ww-btns"><button class="ww-b green" type="button" data-act="propose"${!full || busy ? " disabled" : ""}>${esc(tr("forceGo"))}</button></div></section>`;
      } else if (forced(st)) {
        main = `<section class="ww-card av-forcecard"><p class="av-wait">⏳ ${esc(tr("forceWait", { s: seatName(st.leader), n: size, rule: tr("force_" + forceOf(st).f) }))}</p>
          ${seatGrid((i) => ({ disabled: true, tag: tagsOf(i) }))}</section>`;
      } else if (st.leader === me.seat) {
        const draft = draftOf(st);
        // Start from my draft; else from the last team put to the vote in this quest (a rejected one), to keep or change.
        const prev = [...st.history].reverse().find((h) => h.quest === st.quest);
        const key = `${st.quest}-${st.history.length}-${me.seat}`;
        if (ui.pickKey !== key) { ui.pickKey = key; ui.pick = draft ? [...draft] : prev ? [...prev.team] : []; }
        const full = ui.pick.length === size;
        const same = draft && full && ui.pick.every((x) => draft.includes(x));
        const samePrev = !draft && prev && full && ui.pick.every((x) => prev.team.includes(x));
        main = `<section class="ww-card"><h2>${esc(tr("pickTeam", { n: size }))}</h2>
          ${draft ? `<p class="av-draftnow">🚗 ${esc(tr("draftNow", { n: st.draftN, list: list(draft) }))}${same ? "" : ` <b class="av-changed">${esc(tr("draftChanged"))}</b>`}</p>`
            : samePrev ? `<p class="av-draftnow">↩︎ ${esc(tr("prevKept", { s: seatName(prev.leader) }))}</p>` : ""}
          ${seatGrid((i) => ({ cls: ui.pick.includes(i) ? "sel" : "", attrs: `data-act="pick" data-seat="${i}"`, tag: tagsOf(i) }))}
          <p class="hint">${esc(tr("picked", { k: ui.pick.length, n: size }))}</p>
          <div class="ww-btns">${draft
            ? `<button class="ww-b green" type="button" data-act="propose"${!full || busy ? " disabled" : ""}>${esc(tr(same ? "proposeDraft" : "proposeChanged"))}</button>`
            : `<button class="ww-b gold" type="button" data-act="draft"${!full || busy ? " disabled" : ""}>${esc(tr("draftSend"))}</button>`}</div>
          <p class="hint">${esc(tr("draftHint"))}</p></section>`;
      } else if (draftOf(st)) {
        main = `<section class="ww-card av-draftcard"><h2>🚗 ${esc(tr("draftTitle", { n: st.draftN }))}</h2>
          <p class="big">${esc(list(st.draft))}</p>
          ${seatGrid((i) => ({ disabled: true, cls: st.draft.includes(i) ? "sel" : "dim", tag: tagsOf(i) }))}
          <p class="hint">${esc(tr("draftOthers", { s: seatName(st.leader) }))}</p></section>`;
      } else {
        main = `<section class="ww-card"><p class="av-wait">⏳ ${esc(tr("waitTeam", { s: seatName(st.leader), n: size }))}</p>
          ${seatGrid((i) => ({ disabled: true, tag: tagsOf(i) }))}</section>`;
      }
    } else if (st.phase === "vote") {
      const mine = me.vote;
      main = `<section class="ww-card"><h2>${esc(tr("team", { list: list(st.team) }))}</h2>
        ${seatGrid((i) => ({ disabled: true, cls: st.team.includes(i) ? "sel" : "dim", tag: tagsOf(i) + (V.voted.includes(i) ? "✔️" : "") }))}
        <p>${esc(tr("voteNow"))}</p>
        ${me.watch ? ""
          : mine == null
          ? `<div class="ww-btns"><button class="ww-b green" type="button" data-act="voteAsk" data-arg="1"${busy ? " disabled" : ""}>${esc(tr("approve"))}</button><button class="ww-b red" type="button" data-act="voteAsk" data-arg="0"${busy ? " disabled" : ""}>${esc(tr("reject"))}</button></div>`
          : `<p class="av-voted ${mine ? "yes" : "no"}">🔒 ${esc(tr("yourVote", { v: tr(mine ? "approve" : "reject") }))}</p>`}
        <p class="hint">${esc(tr("votedN", { k: V.voted.length, n }))}</p>
        ${allYesHtml()}</section>`;
    } else if (st.phase === "quest") {
      const onTeam = st.team.includes(me.seat);
      const r0 = me.role;
      const good = !r0 || r0 === "hunzi" ? false
        : r0 === "lancelot_good" || r0 === "lancelot_evil" ? (r0 === "lancelot_good") === ((st.lanceSwaps || 0) % 2 === 0)
        : ROLES[r0].team === "good";
      main = `<section class="ww-card"><h2>${esc(tr("team", { list: list(st.team) }))}</h2>
        ${onTeam && me.card == null ? `<p>${esc(tr("questNow"))}</p>
          <div class="ww-btns av-pick"><button class="ww-b green" type="button" data-act="cardAsk" data-arg="1"${busy ? " disabled" : ""}>${esc(tr("success"))}</button><button class="ww-b red" type="button" data-act="cardAsk" data-arg="0"${good || busy ? " disabled" : ""}>${esc(tr("fail"))}</button></div>
          ${good ? `<p class="hint">${esc(tr("goodOnly"))}</p>` : ""}`
          : onTeam ? `<p class="av-voted ${me.card === false ? "no" : "yes"}">🔒 ${esc(tr("yourCard", { v: tr(me.card === false ? "fail" : "success") }))}</p><p class="av-wait">${esc(tr("played"))}</p>` : ""}
        <p class="hint">${esc(tr("waitQuest", { k: V.played, n: st.team.length }))}</p></section>`;
    } else if (st.phase === "hunzi") {
      main = me.role === "hunzi"
        ? `<section class="ww-card av-excalcard"><h2>${esc(tr("st_hunzi"))}</h2><p class="av-draftnow">${esc(tr("hunziNow"))}</p>
            ${seatGrid((i) => ({ disabled: i === me.seat, attrs: `data-act="follow" data-seat="${i}"`, tag: tagsOf(i) }))}</section>`
        : `<section class="ww-card"><p class="av-wait">⏳ ${esc(tr("hunziWait"))}</p></section>`;
    } else if (st.phase === "excalGive") {
      main = st.leader === me.seat
        ? `<section class="ww-card av-excalcard"><h2>${esc(tr("excalGiveNow"))}</h2>
            ${seatGrid((i) => ({ disabled: !st.team.includes(i) || i === me.seat, cls: st.team.includes(i) ? "" : "dim", attrs: `data-act="excalGive" data-seat="${i}"`, tag: tagsOf(i) }))}</section>`
        : `<section class="ww-card av-excalcard"><p class="av-wait">⏳ ${esc(tr("excalGiveWait", { s: seatName(st.leader) }))}</p></section>`;
    } else if (st.phase === "excalUse") {
      if (st.sword === me.seat) {
        const t = ui.excal;
        main = `<section class="ww-card av-excalcard"><h2>🗡️ ${esc(tr("st_excalUse").replace(/^🗡️\s*/, ""))}</h2>
            <p class="av-draftnow">${esc(tr("excalUseNow"))}</p>
            ${seatGrid((i) => ({ disabled: !st.team.includes(i) || i === me.seat, cls: i === t ? "sel" : st.team.includes(i) ? "" : "dim", attrs: `data-act="excalSel" data-seat="${i}"`, tag: tagsOf(i) }))}
            <div class="ww-btns"><button class="ww-b red" type="button" data-act="excalUse"${t == null || busy ? " disabled" : ""}>${esc(t == null ? tr("excalPickFirst") : tr("excalPick", { s: seatName(t) }))}</button>
              <button class="ww-b sec" type="button" data-act="excalNo"${busy ? " disabled" : ""}>${esc(tr("excalSkip"))}</button></div></section>`;
      } else main = `<section class="ww-card av-excalcard"><p class="av-wait">⏳ ${esc(tr("excalUseWait", { s: seatName(st.sword) }))}</p></section>`;
    } else if (st.phase === "lady") {
      main = st.lady === me.seat
        ? `<section class="ww-card"><h2>${esc(tr("ladyNow"))}</h2>
            ${seatGrid((i) => ({ disabled: (st.ladyUsed || []).includes(i) || i === me.seat, attrs: `data-act="ladyPick" data-seat="${i}"`, tag: tagsOf(i) }))}</section>`
        : `<section class="ww-card"><p class="av-wait">⏳ ${esc(tr("waitLady", { s: seatName(st.lady) }))}</p></section>`;
    } else if (st.phase === "assassin") {
      main = me.role === "assassin"
        ? `<section class="ww-card"><h2>${esc(tr("assassinNow"))}</h2>
            ${seatGrid((i) => ({ disabled: i === me.seat, attrs: `data-act="stab" data-seat="${i}"`, tag: tagsOf(i) }))}</section>`
        : `<section class="ww-card"><p class="av-wait">⏳ ${esc(tr("waitAssassin"))}</p></section>`;
    }
    return stageHtml() + lanceNowHtml() + boardHtml() + main + lastHtml() + (V.status === "over" ? "" : roleHtml());
  }
  // 兰斯洛特: the loyalty card turned before this quest, shown big for the whole quest.
  function lanceNowHtml() {
    const st = V.state;
    const x = st.lance && V.status === "playing" && (st.lanceLog || []).find((e) => e.quest === st.quest);
    if (!x) return "";
    return `<section class="ww-card av-lancecard ${x.swap ? "swap" : "none"}">
      <div class="av-lc-big"><span>${x.swap ? "🔄" : "➖"}</span></div>
      <div><p class="hint">${esc(tr("lanceFlipped", { q: x.quest + 1 }))}</p>
        <p class="av-lc-res">${esc(tr(x.swap ? "lanceSwap" : "lanceNone"))}</p>
        ${x.swap ? `<p class="hint">${esc(tr("lanceSwapHint"))}</p>` : ""}</div>
    </section>`;
  }
  // A new loyalty card turned since this phone last looked: show it once, turning over.
  function lancePopHtml() {
    const st = V && V.state;
    if (!st || !st.lance || V.status === "lobby") return "";
    const log = st.lanceLog || [];
    if (!log.length) return "";
    const x = log[log.length - 1];
    // What this phone last dismissed: the cards turned so far and the quests before the last one (fixed by then,
    // and different in the next game of the same room).
    const k = `hv-av-lance-${V.code}`;
    const sig = JSON.stringify([log, (st.results || []).slice(0, x.quest).map((r) => r.ok)]);
    if (store.get(k) === sig) return "";
    return `<div class="av-modal" role="dialog" aria-modal="true" aria-labelledby="av-lance-title"><div class="ww-card av-lancepop">
      <h2 id="av-lance-title">⚜️ ${esc(tr("lanceFlipped", { q: x.quest + 1 }))}</h2>
      <div class="av-flip ${x.swap ? "swap" : "none"}"><div class="av-flip-in"><div class="av-flip-back">🂠</div><div class="av-flip-front">${x.swap ? "🔄" : "➖"}<small>${esc(tr(x.swap ? "lanceCardSwap" : "lanceCardNone"))}</small></div></div></div>
      <p class="av-lc-res">${esc(tr(x.swap ? "lanceSwap" : "lanceNone"))}</p>
      ${x.swap ? `<p class="hint">${esc(tr("lanceSwapHint"))}</p>` : ""}
      <div class="ww-btns"><button class="ww-b purple" type="button" data-act="lanceSeen" data-arg="${esc(sig)}" data-key="${esc(k)}">${esc(tr("lanceOk"))}</button></div>
    </div></div>`;
  }
  // The latest vote and quest, so everyone sees how it went.
  function lastHtml() {
    const st = V.state;
    const h = st.history[st.history.length - 1];
    const r = st.results[st.results.length - 1];
    if (!h && !r) return "";
    const out = [];
    if (r) out.push(`<p class="${r.ok ? "av-good" : "bad"}"><b>${esc(tr("lastQuest", { q: r.quest + 1, res: tr(r.ok ? "qOk" : "qBad"), f: r.fails }))}</b></p>`);
    const x = r && (st.excalLog || []).find((e) => e.quest === r.quest);
    if (x) out.push(`<p class="av-excal-log">${esc(x.to != null ? tr("logExcal", { a: seatName(x.by), b: seatName(x.to) }) : tr("logExcalNo", { a: seatName(x.by) }))}</p>`);
    if (h) out.push(`<p><b>${esc(tr("lastVote", { who: seatName(h.leader), team: list(h.team) }))}</b> ${h.forced ? `<span class="av-car force">${esc(tr("forceTag"))}</span>` : carBadge(h.ok)}</p>${h.forced ? "" : voteRows(h)}`);
    return `<section class="ww-card">${out.join("")}</section>`;
  }
  function overHtml() {
    const st = V.state;
    const why = st.why === "quests" && st.winner === "evil" ? tr("evilWhyQuests") : tr("why_" + st.why, { s: st.target != null ? seatName(st.target) : "" });
    const roles = V.seats.map((s) => {
      const r = s.role && ROLES[s.role];
      const side = s.side || (r && r.team);
      const changed = s.role === "hunzi" || ((s.role === "lancelot_good" || s.role === "lancelot_evil") && side !== r.team);
      return `<li class="av-li"><span class="av-li-no">${s.seat + 1}</span>${face(s.avatar, s.name)}<b>${esc(s.name)}</b> <span class="${side === "evil" ? "bad" : "av-good"}">${r ? r.icon + " " + esc(roleName(s.role)) : ""}</span>${s.follow != null ? ` <small class="hint">${esc(tr("followed", { s: seatName(s.follow) }))}</small>` : ""}${changed ? ` <small class="${side === "evil" ? "bad" : "av-good"}">${esc(tr("sideNow", { team: tr(side === "evil" ? "teamEvil" : "teamGood") }))}</small>` : ""}</li>`;
    }).join("");
    return `<section class="ww-card av-over ${st.winner === "evil" ? "is-evil" : "is-good"}">
      <h2>${esc(tr(st.winner === "evil" ? "winEvil" : "winGood"))}</h2>
      <p>${esc(why)}</p>
      <p class="hint">${esc(tr("allRoles"))}</p>
      <ol class="av-list">${roles}</ol>
      ${st.noRecord ? `<p class="hint">${esc(tr("recBots"))}</p>` : ""}
      ${"scoreId" in st ? (st.scoreId ? `<div class="ww-btns"><a class="ww-b sec av-link" href="score.html?game=avalon#records">${esc(tr("recSaved"))}</a></div>` : `<p class="hint">${esc(tr("recFailed"))}</p>`) : ""}
      ${V.host ? `<div class="ww-btns"><button class="ww-b green" type="button" data-act="restart"${busy ? " disabled" : ""}>${esc(tr("again"))}</button></div>
        <div class="ww-btns"><button class="ww-b sec" type="button" data-act="close">${esc(tr("close"))}</button></div>`
        : `<p class="av-wait">⏳ ${esc(tr("waitAgain"))}</p><div class="ww-btns"><button class="ww-b sec" type="button" data-act="leave">${esc(tr("leave"))}</button></div>`}
    </section>`;
  }
  function logHtml() {
    const st = V.state;
    const rows = [];
    let r = 0;
    let l = 0;
    const lanceDone = new Set();
    const lanceRow = (qq) => {
      const x = (st.lanceLog || []).find((e) => e.quest === qq);
      if (!x || lanceDone.has(qq)) return;
      lanceDone.add(qq);
      rows.push(`<li class="${x.swap ? "bad" : "hint"}">${esc(tr("logLance", { q: qq + 1, res: tr(x.swap ? "lanceSwap" : "lanceNone") }))}</li>`);
    };
    st.history.forEach((h) => {
      lanceRow(h.quest);
      rows.push(`<li>${esc(tr("logVote", { q: h.quest + 1, s: seatName(h.leader), team: list(h.team) }))} ${h.forced ? `<span class="av-car force">${esc(tr("forceTag"))}</span>` : carBadge(h.ok)}${h.drafts ? ` <small>${esc(tr("logDrafts", { n: h.drafts }))}</small>` : ""}${h.forced ? `<div class="av-vrows"><div class="av-vrow force">${esc(tr("forceLine"))}</div></div>` : voteRows(h)}</li>`);
      if (h.ok) {
        const res = st.results[r];
        if (res && res.quest === h.quest) {
          for (const x of (st.excalLog || []).filter((e) => e.quest === res.quest)) {
            rows.push(`<li class="av-excal-log">${esc(x.to != null ? tr("logExcal", { a: seatName(x.by), b: seatName(x.to) }) : tr("logExcalNo", { a: seatName(x.by) }))}</li>`);
          }
          rows.push(`<li class="${res.ok ? "av-good" : "bad"}"><b>${esc(tr("logQuest", { q: res.quest + 1, res: tr(res.ok ? "qOk" : "qBad"), f: res.fails }))}</b></li>`);
          r++;
          while (st.ladyLog && st.ladyLog[l] && st.ladyLog[l].after === res.quest) {
            rows.push(`<li>${esc(tr("logLady", { a: seatName(st.ladyLog[l].from), b: seatName(st.ladyLog[l].to) }))}</li>`);
            l++;
          }
        }
      }
    });
    if (V.status === "playing") lanceRow(st.quest);
    return `<section class="ww-card"><ol class="ww-log av-log">${rows.join("") || `<li class="hint">${esc(tr("logEmpty"))}</li>`}</ol></section>`;
  }

  // ---------- actions ----------
  const nameValue = () => {
    const el = $("av-name");
    const v = el ? el.value.trim() : "";
    if (v) store.set(NAME_KEY, v);
    return v;
  };
  async function create() {
    if (!HVLoans.userId) { ui.login = true; return render(); }
    const name = nameValue();
    if (!name) return void ((msg = { text: tr("needName"), ok: false }), render());
    busy = true;
    msg = null;
    render();
    try {
      const c = await HVLoans.avRoomCreate(name, DEFAULT_SETTINGS);
      setCode(c);
      V = null;
      busy = false;
      await refresh();
    } catch (e) {
      busy = false;
      msg = { text: errText(e), ok: false };
    }
    render();
  }
  // Going into a room means watching it (观众席); a seat is taken by tapping it.
  async function join(c) {
    if (HVLoans.userId) nameValue();
    if (!/^\d{4}$/.test(c || "")) return void ((msg = { text: tr("needCode"), ok: false }), render());
    setCode(c);
    ui.gone = false;
    V = null;
    lastWatch = 0;
    msg = null;
    render();
    await refresh();
    poll();
  }
  async function copyShare() {
    const url = `${location.origin}${location.pathname}?room=${V.code}`;
    const text = tr("shareText", { code: V.code, url });
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement("textarea");
      t.value = text;
      document.body.appendChild(t);
      t.select();
      try { document.execCommand("copy"); } catch {}
      t.remove();
    }
    msg = { text: tr("copied"), ok: true };
    render();
  }

  $("app").addEventListener("click", (e) => {
    const b = e.target.closest("button, [data-act]");
    if (!b || b.disabled) return;
    if (b.dataset.tab) { ui.tab = b.dataset.tab; return render(); }
    const a = b.dataset.act;
    const seat = b.dataset.seat != null ? Number(b.dataset.seat) : null;
    const set = (V && V.settings) || DEFAULT_SETTINGS;
    switch (a) {
      case "create": return create();
      case "joinCode": return join(($("av-code") || {}).value?.trim());
      case "rejoin": return join(b.dataset.code);
      case "sit": {
        if (!HVLoans.userId) { ui.login = true; return render(); }
        const name = nameValue() || store.get(NAME_KEY);
        if (!name) { msg = { text: tr("needName"), ok: false }; render(); if ($("av-name")) $("av-name").focus(); return; }
        return act("sit", { seat, name });
      }
      case "stand": return act("stand");
      case "standAsk": if (confirm(tr("standAsk"))) act("stand"); return;
      case "allYes": return allYes();
      case "botMode": ui.botMode = !ui.botMode; return render();
      case "loginNo": ui.login = false; return render();
      case "lanceSeen": store.set(b.dataset.key, b.dataset.arg); return render();
      case "home": setCode(null); V = null; ui.gone = false; msg = null; return render();
      case "share": return copyShare();
      case "kick": {
        const s = V.seats.find((x) => x.seat === seat);
        if (s && confirm(tr(s.bot || V.status !== "lobby" ? "kickAsk" : "kickWatchAsk", { name: s.name }))) act("kick", { seat });
        return;
      }
      case "leave":
        if (confirm(tr("leaveAsk"))) act("leave").then(() => { setCode(null); V = null; render(); });
        return;
      case "close":
        if (confirm(tr("closeAsk"))) act("close");
        return;
      case "role": {
        const r = b.dataset.arg;
        const roles = set.roles.includes(r) ? set.roles.filter((x) => x !== r) : [...set.roles, r];
        return act("settings", { ...set, roles });
      }
      case "board": {
        const bd = PRESETS.find((x) => x.id === b.dataset.arg);
        return act("settings", bd ? { ...set, roles: bd.roles, board: bd.id, size: bd.size } : { ...set, board: null, size: null });
      }
      case "sw": {
        const key = b.dataset.arg;
        const on = key === "openVotes" ? set[key] !== false : !!set[key];
        return act("settings", { ...set, [key]: !on });
      }
      case "force": return act("settings", { ...set, force: b.dataset.arg });
      case "pref": return act("pref", { pref: b.dataset.arg === "any" ? null : b.dataset.arg });
      case "start": ui.showRole = false; ui.tab = "game"; return act("start");
      case "restart": ui.showRole = false; return act("restart");
      case "addBot": return act("addBot", seat != null ? { seat } : {});
      case "askAs": ui.ask = b.dataset.seat === "" ? null : Number(b.dataset.seat); return render();
      case "askNo": ui.ask = undefined; return render();
      case "askYes":
        ui.excal = null;
        ui.as = ui.ask;
        ui.ask = undefined;
        ui.showRole = false;
        ui.pickKey = "";
        ui.switching = true; // shown as loading until the new eyes arrive
        render();
        return refresh().finally(() => { ui.switching = false; render(); });
      case "showRole": ui.showRole = true; return render();
      case "hideRole": ui.showRole = false; return render();
      case "pick": {
        const size = V.state.sizes[V.state.quest];
        if (ui.pick.includes(seat)) ui.pick = ui.pick.filter((x) => x !== seat);
        else if (ui.pick.length < size) ui.pick = [...ui.pick, seat];
        return render();
      }
      case "draft": return act("draft", { team: ui.pick });
      case "propose": return act("propose", { team: ui.pick });
      case "voteAsk": ui.vote = Number(b.dataset.arg); return render();
      case "voteNo": ui.vote = null; return render();
      case "voteYes": {
        const approve = ui.vote === 1;
        ui.vote = null;
        return act("vote", { approve });
      }
      case "cardAsk": ui.card = Number(b.dataset.arg); return render();
      case "cardNo": ui.card = null; return render();
      case "cardYes": {
        const success = ui.card === 1;
        ui.card = null;
        return act("quest", { success });
      }
      case "ladyPick": return act("lady", { seat });
      case "excalGive": return act("excalGive", { seat });
      case "follow":
        if (!confirm(tr("followAsk", { s: seatName(seat) }))) return;
        return act("follow", { seat });
      case "excalSel": ui.excal = seat; return render();
      case "excalUse": {
        const t = ui.excal;
        if (t == null || !confirm(tr("excalPick", { s: seatName(t) }) + "？")) return;
        ui.excal = null;
        return act("excal", { seat: t });
      }
      case "excalNo": ui.excal = null; return act("excal", {});
      case "stab": return act("assassin", { seat });
    }
  });
  $("app").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target.matches("#av-code, #av-name")) return;
    e.preventDefault();
    if ($("av-code") && $("av-code").value.trim()) join($("av-code").value.trim());
  });
  $("lang-toggle").addEventListener("click", () => HVI18n.toggle());
  if (window.HVI18n) HVI18n.onChange(render);

  // ---------- start ----------
  render();
  if (window.HVLoans && HVLoans.enabled) {
    if (HVLoans.userId && !store.get(NAME_KEY))
      HVLoans.profile(HVLoans.userId).then((p) => {
        if (p && p.name && !store.get(NAME_KEY)) {
          store.set(NAME_KEY, p.name);
          if ($("av-name") && !$("av-name").value) $("av-name").value = p.name;
        }
      }, () => {});
    if (code) refresh();
    poll();
  }
})();
