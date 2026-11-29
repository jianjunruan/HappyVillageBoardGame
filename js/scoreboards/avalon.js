// 抵抗组织：阿瓦隆 Avalon: each player's role (身份). Picking a role also puts the player on its side (正义方 / 邪恶方,
// "team" below; the sides are in data/games.json), so only the winning side has to be picked.
// Role names follow the Simplified Chinese edition; the text is a short reminder of what each role knows or does.
(() => {
  const DOES = { zh: "能力", en: "Ability" };
  const GOOD = { zh: "正义方", en: "Good" };
  const EVIL = { zh: "邪恶方", en: "Evil" };
  const SIDE = { zh: "阵营", en: "Side" };
  const role = (key, team, zh, en, icon, color, z, e) => ({
    key,
    team,
    group: team,
    name: { zh, en },
    icon,
    color,
    summary: team === "good" ? GOOD : EVIL, // shown on the player's button once picked
    rows: [
      { label: SIDE, text: team === "good" ? GOOD : EVIL },
      { label: DOES, text: { zh: z, en: e } },
    ],
  });

  HVScoreboard.register("avalon", {
    name: { zh: "抵抗组织：阿瓦隆", en: "The Resistance: Avalon" },
    playerFields: [
      {
        key: "role",
        type: "cards",
        label: { zh: "身份", en: "Role" },
        statsTitle: { zh: "身份统计", en: "Roles" },
        favLabel: { zh: "常拿身份", en: "Most played role" },
        allowCustom: false,
        groups: [
          { key: "good", label: { zh: "正义方", en: "Good" } },
          { key: "evil", label: { zh: "邪恶方", en: "Evil" } },
        ],
        options: [
          role("merlin", "good", "梅林", "Merlin", "🧙", "#2c6fbb", "知道除莫德雷德以外的所有坏人；邪恶方输掉任务后，刺客刺中梅林就反败为胜。",
            "Knows every evil player except Mordred. If the Assassin names Merlin at the end, evil wins anyway."),
          role("percival", "good", "派西维尔", "Percival", "🛡️", "#3f8fd1", "知道谁是梅林（加入莫甘娜后，看到两个人，分不清哪个是真梅林）。",
            "Knows who Merlin is (with Morgana in the game, sees two players and can't tell which is real)."),
          role("loyal", "good", "亚瑟的忠臣", "Loyal Servant of Arthur", "⚔️", "#5b8fb9", "没有特殊能力，靠推理和投票帮正义方完成任务。",
            "No special power: helps good win quests by reasoning and voting."),
          role("assassin", "evil", "刺客", "Assassin", "🗡️", "#8e2b2b", "正义方完成 3 次任务后，刺客可以刺杀一人；刺中梅林则邪恶方获胜。",
            "When good completes 3 quests, names one player; if it's Merlin, evil wins."),
          role("morgana", "evil", "莫甘娜", "Morgana", "🔮", "#a83a6a", "在派西维尔眼里看起来也像梅林，用来迷惑派西维尔。",
            "Appears as Merlin to Percival, to confuse him."),
          role("mordred", "evil", "莫德雷德", "Mordred", "👑", "#6d1f1f", "梅林看不到他是坏人。",
            "Hidden from Merlin."),
          role("oberon", "evil", "奥伯伦", "Oberon", "🌑", "#4a3b5c", "坏人之间互相不认识奥伯伦，他也不知道其他坏人是谁。",
            "Doesn't know the other evil players, and they don't know him."),
          role("minion", "evil", "莫德雷德的爪牙", "Minion of Mordred", "😈", "#a44a3f", "没有特殊能力，和其他坏人互相认识，暗中破坏任务。",
            "No special power: knows the other evil players and secretly fails quests."),
        ],
      },
    ],
  });
})();
