// 头像 (player avatars). A player's profile has avatar = null (the first character of their name — the default look),
// "p:<id>" (one of the website's own avatars below) or "u:<file>" (a picture they uploaded; see HVLoans.uploadAvatar).
//
// Anywhere a name is shown, HVAvatar.tag(name) gives a small round avatar: the first character of the name at once,
// swapped for the player's chosen avatar as soon as the list of avatars has loaded (it is loaded once per page, and
// matched by the profile's nickname or any of its other names, like game records are).
window.HVAvatar = (() => {
  // The website's own avatars: small-town things, each on its own colour.
  const PRESETS = [
    { id: "house", emoji: "🏡", bg: "#f6c177", zh: "小屋", en: "House" },
    { id: "dice", emoji: "🎲", bg: "#ef8a8a", zh: "骰子", en: "Dice" },
    { id: "cards", emoji: "🃏", bg: "#9db7f5", zh: "纸牌", en: "Cards" },
    { id: "cat", emoji: "🐱", bg: "#f5d08a", zh: "小猫", en: "Cat" },
    { id: "dog", emoji: "🐶", bg: "#d9b38c", zh: "小狗", en: "Dog" },
    { id: "fox", emoji: "🦊", bg: "#f4a261", zh: "狐狸", en: "Fox" },
    { id: "bear", emoji: "🐻", bg: "#c8a27a", zh: "小熊", en: "Bear" },
    { id: "rabbit", emoji: "🐰", bg: "#f7c6d9", zh: "兔子", en: "Rabbit" },
    { id: "frog", emoji: "🐸", bg: "#a8d98a", zh: "青蛙", en: "Frog" },
    { id: "flower", emoji: "🌻", bg: "#ffe08a", zh: "向日葵", en: "Sunflower" },
    { id: "tree", emoji: "🌳", bg: "#9fd3a8", zh: "大树", en: "Tree" },
    { id: "mushroom", emoji: "🍄", bg: "#f2a7a0", zh: "蘑菇", en: "Mushroom" },
    { id: "coffee", emoji: "☕", bg: "#d7b899", zh: "咖啡", en: "Coffee" },
    { id: "cake", emoji: "🍰", bg: "#f9d3e0", zh: "蛋糕", en: "Cake" },
    { id: "wizard", emoji: "🧙", bg: "#b9a6f2", zh: "巫师", en: "Wizard" },
    { id: "crown", emoji: "👑", bg: "#ffd36e", zh: "皇冠", en: "Crown" },
  ];
  const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const key = (n) => String(n || "").trim().toLowerCase();
  const first = (n) => Array.from(String(n || "").trim())[0] || "?";
  // The default look: the first character on a colour picked from the name (the same name, the same colour).
  const hue = (n) => {
    let h = 2166136261;
    for (const c of key(n)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    return (h % 24) * 15;
  };

  // The inside of an avatar for a value (null / "p:…" / "u:…") and name: { html, style, kind }.
  function look(value, name) {
    const v = String(value || "");
    if (v.startsWith("p:") && byId[v.slice(2)]) {
      const p = byId[v.slice(2)];
      return { kind: "preset", html: `<span aria-hidden="true">${p.emoji}</span>`, style: `background:${p.bg}` };
    }
    if (v.startsWith("u:") && window.HVLoans && HVLoans.enabled)
      return { kind: "photo", html: `<img src="${esc(HVLoans.avatarUrl(v.slice(2)))}" alt="" loading="lazy" decoding="async">`, style: "" };
    return { kind: "letter", html: esc(first(name)), style: `background:hsl(${hue(name)} 55% 52%)` };
  }
  // A round avatar. size: "s" (next to a name in a list, the default), "m" or "l" (profile page).
  function html(value, name, size = "s", attrs = "") {
    const l = look(value, name);
    return `<span class="hv-ava hv-ava-${size} is-${l.kind}"${l.style ? ` style="${l.style}"` : ""}${attrs} aria-hidden="true">${l.html}</span>`;
  }

  // name → avatar value, for every account that chose one. Loaded once, the first time a tag is shown.
  let map = null;
  let loading = null;
  function load() {
    if (loading) return loading;
    if (!window.HVLoans || !HVLoans.enabled) return (loading = Promise.resolve());
    loading = HVLoans.avatarProfiles().then(
      (rows) => {
        map = new Map();
        for (const r of rows || []) for (const n of [r.name, ...(r.aliases || [])]) if (key(n) && !map.has(key(n))) map.set(key(n), r.avatar);
        fill(document);
      },
      () => { map = new Map(); }
    );
    return loading;
  }
  const valueOf = (name) => (map && map.get(key(name))) || null;
  // A small avatar for a shown name (data-ava-name lets it be swapped for the chosen avatar once loaded).
  function tag(name, size = "s") {
    if (!String(name || "").trim()) return "";
    load();
    return html(valueOf(name), name, size, ` data-ava-name="${esc(String(name).trim())}"`);
  }
  // Swap every tag under root for its player's avatar (pages redraw often, so new tags are filled as they appear).
  function fill(root) {
    if (!map) return;
    for (const el of (root || document).querySelectorAll("[data-ava-name]")) {
      const name = el.dataset.avaName;
      const v = valueOf(name);
      if ((el.dataset.avaV || "") === (v || "")) continue;
      el.dataset.avaV = v || "";
      const l = look(v, name);
      el.className = el.className.replace(/\bis-(letter|preset|photo)\b/, "is-" + l.kind);
      el.setAttribute("style", l.style);
      el.innerHTML = l.html;
    }
  }
  if (typeof MutationObserver !== "undefined")
    new MutationObserver(() => map && fill(document)).observe(document.documentElement, { childList: true, subtree: true });
  // After the signed-in player changes their own avatar, show it at once everywhere on the page.
  function remember(names, value) {
    if (!map) map = new Map();
    for (const n of names) if (key(n)) value ? map.set(key(n), value) : map.delete(key(n));
    fill(document);
  }

  // Makes a picture square (the middle of it) and small, as a JPEG blob for uploading.
  async function squareImage(file, size = 320) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => {
        const i = new Image();
        i.onload = () => ok(i);
        i.onerror = () => no(new Error("could not read the picture"));
        i.src = url;
      });
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement("canvas");
      c.width = c.height = Math.min(size, side);
      const g = c.getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, c.width, c.height);
      return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("could not read the picture"))), "image/jpeg", 0.88));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return { PRESETS, look, html, tag, fill, load, remember, squareImage };
})();
