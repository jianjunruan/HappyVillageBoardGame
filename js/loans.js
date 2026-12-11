// Board game loans, stored in Supabase (setup: docs/SUPABASE.md, tables: supabase/schema.sql).
// Talks to Supabase's REST API with plain fetch, so no extra library is needed.
// Until config.js has supabaseUrl and supabaseAnonKey, `enabled` is false and the site hides loans.
window.HVLoans = (() => {
  const { supabaseUrl, supabaseAnonKey } = window.HV_CONFIG;
  const enabled = Boolean(supabaseUrl && supabaseAnonKey);
  // Just the project address; a pasted ".../rest/v1/" ending is removed.
  const base = (supabaseUrl || "").replace(/\/+$/, "").replace(/\/(rest|auth)\/v1$/, "");
  const STORE_KEY = "hv-admin-session";
  const LOAN_FIELDS = "id,game_id,borrower,quantity,loaned_at,due_date,returned_at";
  // Rulebooks live in the public Storage bucket "rulebooks", one PDF per game: <game id>.pdf
  const RULEBOOKS = "rulebooks";
  const RULEBOOK_MAX = 50 * 1024 * 1024; // the free plan's per-file limit
  const rulebookPath = (gameId) => `${RULEBOOKS}/${encodeURIComponent(gameId)}.pdf`;
  // Event organizers (负责人) and their QR code pictures.
  const STAFF_FIELDS = "id,name,phone,wechat,xhs,wechat_qr,xhs_qr";
  const QR_BUCKET = "staff-qr";
  const AVATAR_BUCKET = "avatars"; // uploaded player avatars (头像)
  const WISH_PHOTO_BUCKET = "game-wish-photos"; // 想玩桌游 photos (anyone can add)
  const SCRIPT_BUCKET = "script-files"; // 剧本杀 files: private, admins and the script's hosts only

  function readSession() {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY));
    } catch {
      return null;
    }
  }
  function saveSession(s) {
    session = s;
    try {
      s ? localStorage.setItem(STORE_KEY, JSON.stringify(s)) : localStorage.removeItem(STORE_KEY);
    } catch {}
  }
  let session = readSession();

  async function parse(res) {
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!res.ok) {
      const err = new Error((data && (data.error_description || data.msg || data.message || data.error)) || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = data && data.code; // e.g. "HVC01" = not enough sets left, "HVC02" = fewer sets than on loan, "42501" = not an admin
      throw err;
    }
    return data;
  }

  async function signInWith(grant, body) {
    const res = await fetch(`${base}/auth/v1/token?grant_type=${grant}`, {
      method: "POST",
      headers: { apikey: supabaseAnonKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await parse(res);
    keepSession(data);
  }
  function keepSession(data) {
    saveSession({
      access: data.access_token,
      refresh: data.refresh_token,
      expires: Date.now() + Number(data.expires_in || 3600) * 1000,
      email: data.user && data.user.email,
      id: data.user && data.user.id,
    });
  }
  // The signed-in user's id: saved at sign-in, or read from the token for sign-ins saved by older versions.
  function userIdOf(s) {
    if (!s) return null;
    if (s.id) return s.id;
    try {
      const part = s.access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(decodeURIComponent(escape(atob(part)))).sub || null;
    } catch {
      return null;
    }
  }
  // Auth API calls (sign-up, password reset); redirectTo is where the email link opens.
  async function auth(path, { method = "POST", body, token, redirectTo } = {}) {
    const headers = { apikey: supabaseAnonKey, "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const q = redirectTo ? `${path.includes("?") ? "&" : "?"}redirect_to=${encodeURIComponent(redirectTo)}` : "";
    return parse(await fetch(`${base}/auth/v1${path}${q}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  }

  // Refreshes the login a minute before it expires; a failed refresh signs the admin out.
  async function accessToken() {
    if (!session) throw Object.assign(new Error("Not signed in"), { status: 401 });
    if (Date.now() > session.expires - 60000) {
      try {
        await signInWith("refresh_token", { refresh_token: session.refresh });
      } catch (e) {
        saveSession(null);
        throw e;
      }
    }
    return session.access;
  }

  // { present, storage, withOwner, owner } -> a game_copies row. A blank owner is stored as null.
  function toRow(gameId, { present = 0, storage = 0, withOwner = 0, owner = "", rulebookFrom = null }) {
    const name = String(owner || "").trim();
    return {
      game_id: gameId,
      copies: present + storage + withOwner,
      storage_copies: storage,
      owner_copies: withOwner,
      owner: name || null,
      rulebook_from: rulebookFrom ?? null, // null = default from games.json, "" = none
    };
  }

  // withCount: also ask for the total number of matching rows (for paging) and return { rows, total }.
  async function request(path, { method = "GET", body, admin = false, prefer, withCount = false } = {}) {
    // Public reads send only the apikey header, which works with both the newer publishable key (sb_publishable_…)
    // and the legacy anon key. Admin calls add the signed-in user's token.
    // admin: "ifSignedIn" sends the token only when someone is signed in (for reads admins see more of).
    const headers = { apikey: supabaseAnonKey, "Content-Type": "application/json" };
    if (admin === "ifSignedIn") {
      if (session) {
        try {
          headers.Authorization = `Bearer ${await accessToken()}`;
        } catch {}
      }
    } else if (admin) headers.Authorization = `Bearer ${await accessToken()}`;
    if (prefer) headers.Prefer = prefer;
    if (withCount) headers.Prefer = [prefer, "count=exact"].filter(Boolean).join(", ");
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
    if (!withCount) return parse(res);
    const range = res.headers.get("Content-Range") || ""; // e.g. "0-9/37" or "*/0"
    const rows = await parse(res);
    const total = Number(range.split("/")[1]);
    return { rows, total: Number.isFinite(total) ? total : rows.length };
  }

  // Storage API calls. Uploads send the file itself, not JSON.
  async function storage(path, { method = "GET", admin = false, json, body, headers: extra = {} } = {}) {
    const headers = { apikey: supabaseAnonKey, ...extra };
    if (admin) headers.Authorization = `Bearer ${await accessToken()}`;
    // The legacy anon key is a JWT and Storage also expects it as the bearer token; publishable keys go in apikey only.
    else if (/^eyJ/.test(supabaseAnonKey)) headers.Authorization = `Bearer ${supabaseAnonKey}`;
    if (json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(json);
    }
    return parse(await fetch(base + "/storage/v1" + path, { method, headers, body, cache: "no-store" }));
  }

  // Deletes one row as an admin. "select=id" keeps the reply to columns the website may read.
  async function adminDelete(table, id) {
    const rows = await request(`/rest/v1/${table}?id=eq.${encodeURIComponent(id)}&select=id`, {
      method: "DELETE",
      admin: true,
      prefer: "return=representation",
    });
    if (!rows.length) throw Object.assign(new Error("Nothing deleted"), { code: "nothing-updated" });
  }

  return {
    enabled,
    get user() {
      return session && session.email;
    },
    get userId() {
      return userIdOf(session);
    },
    signIn: (email, password) => signInWith("password", { email, password }),
    // ---------- player accounts ----------
    // Returns { signedIn: true } when the account can be used at once, or { confirm: true } when Supabase sent a
    // confirmation email first (the "Confirm email" setting).
    // contact: { phone, wechat } (at least one); kept with the new account and saved to profile_contacts by the database.
    async signUp(email, password, redirectTo, contact = null) {
      const data = await auth("/signup", { body: { email, password, ...(contact ? { data: contact } : {}) }, redirectTo });
      if (data && data.access_token) {
        keepSession(data);
        return { signedIn: true };
      }
      return { confirm: true };
    },
    // Sends a password reset email; its link opens redirectTo signed in, to choose a new password.
    sendPasswordReset: (email, redirectTo) => auth("/recover", { body: { email }, redirectTo }),
    // After an email link (sign-up confirmation or password reset) the address ends with
    // #access_token=…&refresh_token=…&type=signup|recovery. Signs in from it and returns the type, or null.
    async signInFromLink(hash) {
      const h = new URLSearchParams(String(hash || "").replace(/^#/, ""));
      if (h.get("error_description")) throw Object.assign(new Error(h.get("error_description")), { code: "link-error" });
      const access = h.get("access_token");
      if (!access) return null;
      const user = await auth("/user", { method: "GET", token: access });
      keepSession({ access_token: access, refresh_token: h.get("refresh_token"), expires_in: h.get("expires_in"), user });
      return h.get("type") || "signup";
    },
    async changePassword(password) {
      await auth("/user", { method: "PUT", token: await accessToken(), body: { password } });
    },
    // Profiles: { user_id, name, aliases: [], bio }. null when the player hasn't made one yet.
    // Every player account's nickname and other names (public), for picking players when scoring.
    allProfiles: () => request("/rest/v1/profiles?select=name,aliases&order=name.asc&limit=5000"),
    async profile(userId) {
      const rows = await request(`/rest/v1/profiles?user_id=eq.${encodeURIComponent(userId)}&select=user_id,name,aliases,bio,avatar,created_at`);
      return rows[0] || null;
    },
    // ---------- avatars (头像; js/avatar.js shows them) ----------
    // Every player account that has chosen an avatar: [{ name, aliases, avatar }].
    avatarProfiles: () => request("/rest/v1/profiles?select=name,aliases,avatar&avatar=not.is.null&limit=5000"),
    // value: null (the first character of the name), "p:<id>" (a website avatar) or "u:<file>" (uploaded).
    async setAvatar(value) {
      const id = userIdOf(session);
      const rows = await request(`/rest/v1/profiles?user_id=eq.${encodeURIComponent(id)}&select=avatar`, {
        method: "PATCH", admin: true, prefer: "return=representation", body: { avatar: value },
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0].avatar;
    },
    // A square picture (blob, already made small) under a random name in the public bucket. Returns the file name.
    async uploadAvatar(blob) {
      const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      const name = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("") + "." + ext;
      await storage(`/object/${AVATAR_BUCKET}/${name}`, {
        method: "POST",
        admin: true,
        body: blob,
        headers: { "Content-Type": blob.type || "image/jpeg", "cache-control": "max-age=31536000" },
      });
      return name;
    },
    deleteAvatar: (name) => storage(`/object/${AVATAR_BUCKET}/${encodeURIComponent(name)}`, { method: "DELETE", admin: true }),
    avatarUrl: (name) => `${base}/storage/v1/object/public/${AVATAR_BUCKET}/${encodeURIComponent(name)}`,
    // A player's private contact { phone, wechat }, or null. Only the player themselves and admins get it.
    async contact(userId) {
      const rows = await request(`/rest/v1/profile_contacts?user_id=eq.${encodeURIComponent(userId)}&select=phone,wechat`, { admin: true });
      return rows[0] || null;
    },
    // Saves the signed-in player's contact { phone, wechat } (at least one).
    async saveContact(fields, exists) {
      const id = userIdOf(session);
      const rows = await request(exists ? `/rest/v1/profile_contacts?user_id=eq.${encodeURIComponent(id)}&select=phone,wechat` : "/rest/v1/profile_contacts?select=phone,wechat", {
        method: exists ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body: exists ? fields : { user_id: id, ...fields },
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    // Saves the signed-in player's profile: { name, aliases, bio }.
    async saveProfile(fields, exists) {
      const id = userIdOf(session);
      const rows = await request(exists ? `/rest/v1/profiles?user_id=eq.${encodeURIComponent(id)}&select=user_id,name,aliases,bio,avatar,created_at` : "/rest/v1/profiles?select=user_id,name,aliases,bio,avatar,created_at", {
        method: exists ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body: exists ? fields : { user_id: id, ...fields },
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    // Every saved game record with one of these player names, newest first.
    playerScores: (names) => request("/rest/v1/rpc/player_scores", { method: "POST", body: { p_names: names } }),
    // The signed-in player's event sign-ups, and their sign-up ids at one event.
    mySignups: () => request("/rest/v1/rpc/my_event_signups", { method: "POST", admin: true, body: {} }),
    // One page of the signed-in player's sign-ups: current (event today or later) or past. Returns { total, rows }.
    mySignupsPage: (today, past, offset, limit = 10) =>
      request("/rest/v1/rpc/my_event_signups_page", { method: "POST", admin: true, body: { p_today: today, p_past: past, p_offset: offset, p_limit: limit } }),
    // Admins only: the event's sign-ups made from a player account: [{ player_id, user_id, profile_name }].
    // Admins only: each sign-up's contact: [{ player_id, phone, wechat }].
    eventContacts: (eventId) => request("/rest/v1/rpc/event_contacts", { method: "POST", admin: true, body: { p_event: eventId } }),
    eventPlayerAccounts: (eventId) => request("/rest/v1/rpc/event_player_accounts", { method: "POST", admin: true, body: { p_event: eventId } }),
    // Admins only: everyone who ever signed up, across all events, plus player accounts with no sign-ups:
    // [{ user_id (null = not registered), profile_name, name, events, signups, first_date, last_date }].
    // Admins only: renames every sign-up made without an account under oldName to newName, or (with userId) merges them
    // into that player account (adding the old name to its other names). Returns { changed, alias: "added" | "had" | "full" | null, old }.
    mergeGuest: (oldName, newName, userId = null) =>
      request("/rest/v1/rpc/admin_merge_guest", { method: "POST", admin: true, body: { p_old: oldName, p_new: newName, ...(userId ? { p_user: userId } : {}) } }),
    playerRoster: () => request("/rest/v1/rpc/admin_player_roster", { method: "POST", admin: true, body: {} }),
    // ---------- event feedback (活动反馈), anonymous ----------
    // fb: { rating 1–5, likes: ["games", "people", "teaching", "vibe", "venue", "other"], again: "yes" | "maybe" | "no" | null,
    //       improve, name ("" = anonymous), likeOther (their words when they picked "other") }
    submitFeedback: (eventId, token, fb) =>
      request("/rest/v1/rpc/submit_event_feedback", {
        method: "POST",
        body: {
          p_event: eventId,
          p_token: token,
          p_rating: fb.rating,
          p_likes: fb.likes || [],
          p_again: fb.again || null,
          p_improve: fb.improve || "",
          p_name: fb.name || "", // empty: anonymous
          p_like_other: fb.likeOther || "",
        },
      }),
    // This browser's own feedback for the event, or null.
    async myFeedback(eventId, token) {
      const rows = await request("/rest/v1/rpc/my_event_feedback", { method: "POST", body: { p_event: eventId, p_token: token } });
      return rows[0] || null;
    },
    // Admins only: every answer for the event, newest first.
    eventFeedback: (eventId) => request("/rest/v1/rpc/admin_event_feedback", { method: "POST", admin: true, body: { p_event: eventId } }),
    // Admins only: [{ event_id, answers, average }].
    feedbackSummary: () => request("/rest/v1/rpc/admin_feedback_summary", { method: "POST", admin: true, body: {} }),
    // Admins only: every answer for every event, newest first (全部反馈 page): [{ id, event_id, event_title, event_date,
    // rating, likes, again, improve, name, like_other, created_at, updated_at, is_read }].
    allFeedback: () => request("/rest/v1/rpc/admin_all_feedback", { method: "POST", admin: true, body: {} }),
    // Admins only: how many answers nobody has read yet.
    async feedbackUnread() {
      const n = await request("/rest/v1/rpc/admin_feedback_unread", { method: "POST", admin: true, body: {} });
      return Number(n) || 0;
    },
    // Admins only: marks the answers of one event (or all, eventId null) read, up to `before` (an ISO time).
    markFeedbackRead: (eventId, before) =>
      request("/rest/v1/rpc/admin_mark_feedback_read", { method: "POST", admin: true, body: { p_event: eventId ?? null, p_before: before || new Date().toISOString() } }),
    myEventPlayerIds: (eventId) => request("/rest/v1/rpc/my_event_player_ids", { method: "POST", admin: true, body: { p_event: eventId } }),
    signOut() {
      if (session) {
        fetch(`${base}/auth/v1/logout`, {
          method: "POST",
          headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${session.access}` },
        }).catch(() => {});
      }
      saveSession(null);
    },
    // True if the signed-in account is in public.admins (asks the database, so it can't be faked in the browser).
    async isAdmin() {
      return (await request("/rest/v1/rpc/is_admin", { method: "POST", admin: true, body: {} })) === true;
    },
    // Open loans grouped by game id, oldest first: { "catan": [{ id, borrower, quantity, loaned_at, due_date }, ...], ... }
    async active() {
      const rows = await request(`/rest/v1/loans?returned_at=is.null&order=loaned_at.asc&select=${LOAN_FIELDS}`);
      const byGame = {};
      for (const r of rows) (byGame[r.game_id] ||= []).push(r);
      return byGame;
    },
    // Sets per location and the owner, saved by an admin:
    // { "catan": { present: 1, storage: 1, withOwner: 0, owner: "" }, ... }. Games not listed have 1 set, present.
    async gameInfo() {
      const rows = await request("/rest/v1/game_copies?select=game_id,copies,storage_copies,owner_copies,owner,rulebook_from");
      return Object.fromEntries(
        rows.map((r) => [
          r.game_id,
          {
            present: r.copies - r.storage_copies - (r.owner_copies || 0),
            storage: r.storage_copies,
            withOwner: r.owner_copies || 0,
            owner: r.owner || "",
            rulebookFrom: r.rulebook_from, // null = default from games.json, "" = none, else a game id
          },
        ])
      );
    },
    // Saves many games in one request: [{ game_id, present, storage, withOwner, owner }, ...]. All or nothing: if one row is
    // refused (e.g. fewer sets than are on loan), none are saved.
    async saveGameInfoMany(rows) {
      if (!rows.length) return;
      await request("/rest/v1/game_copies?on_conflict=game_id", {
        method: "POST",
        admin: true,
        prefer: "resolution=merge-duplicates,return=minimal",
        body: rows.map((r) => toRow(r.game_id, r)),
      });
    },
    async saveGameInfo(gameId, sets) {
      await request("/rest/v1/game_copies?on_conflict=game_id", {
        method: "POST",
        admin: true,
        prefer: "resolution=merge-duplicates,return=minimal",
        body: toRow(gameId, sets),
      });
    },
    // Rulebooks that exist: { "catan": { updated: "2026-11-06T…", size: 1234567 }, ... }
    async rulebooks() {
      const items = await storage(`/object/list/${RULEBOOKS}`, {
        method: "POST",
        json: { prefix: "", limit: 1000, offset: 0, sortBy: { column: "name", order: "asc" } },
      });
      const out = {};
      for (const it of items || []) {
        if (!/\.pdf$/i.test(it.name) || !it.id) continue; // skip folders
        out[decodeURIComponent(it.name.replace(/\.pdf$/i, ""))] = { updated: it.updated_at, size: it.metadata && it.metadata.size };
      }
      return out;
    },
    // Public link; "?v=" changes when the file is replaced, so browsers don't show an old copy.
    rulebookUrl(gameId, info) {
      const v = info && info.updated ? `?v=${Date.parse(info.updated)}` : "";
      return `${base}/storage/v1/object/public/${rulebookPath(gameId)}${v}`;
    },
    // Uploads (or replaces) a game's rulebook. Admins only (Storage policies in schema.sql).
    async uploadRulebook(gameId, file) {
      if (!file) throw Object.assign(new Error("No file"), { code: "rulebook-none" });
      // Phones don't always say a file is a PDF (no type, or a name without ".pdf"), so also look at its first bytes.
      const looksPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "") ||
        (await file.slice(0, 5).text().catch(() => "")) === "%PDF-";
      if (!looksPdf) throw Object.assign(new Error("Not a PDF"), { code: "rulebook-not-pdf" });
      if (file.size > RULEBOOK_MAX) throw Object.assign(new Error("Too big"), { code: "rulebook-too-big" });
      await storage(`/object/${rulebookPath(gameId)}`, {
        method: "POST",
        admin: true,
        body: file,
        headers: { "Content-Type": "application/pdf", "x-upsert": "true", "cache-control": "max-age=300" },
      });
    },
    async deleteRulebook(gameId) {
      await storage(`/object/${rulebookPath(gameId)}`, { method: "DELETE", admin: true });
    },
    // ---------- 剧本杀 files (private bucket) and hosts (主持人) ----------
    // Who hosts a script: [{ user_id, name }] (name: their account nickname, "" if they have no profile yet).
    async scriptHosts(gameId) {
      const rows = await request(`/rest/v1/script_hosts?game_id=eq.${encodeURIComponent(gameId)}&select=user_id,created_at&order=created_at.asc`);
      if (!rows.length) return [];
      const ids = rows.map((r) => r.user_id);
      const profs = await request(`/rest/v1/profiles?user_id=in.(${ids.map(encodeURIComponent).join(",")})&select=user_id,name`);
      const name = new Map(profs.map((p) => [p.user_id, p.name]));
      return rows.map((r) => ({ user_id: r.user_id, name: name.get(r.user_id) || "" }));
    },
    // Registered players to pick a host from: [{ user_id, name }], by name.
    playersToPick: () => request("/rest/v1/profiles?select=user_id,name&order=name.asc&limit=5000"),
    addScriptHost: (gameId, userId) =>
      request("/rest/v1/script_hosts", { method: "POST", admin: true, prefer: "return=minimal", body: { game_id: gameId, user_id: userId } }),
    async removeScriptHost(gameId, userId) {
      const rows = await request(`/rest/v1/script_hosts?game_id=eq.${encodeURIComponent(gameId)}&user_id=eq.${encodeURIComponent(userId)}&select=user_id`, {
        method: "DELETE",
        admin: true,
        prefer: "return=representation",
      });
      if (!rows.length) throw Object.assign(new Error("Nothing deleted"), { code: "nothing-updated" });
    },
    // A script's files with signed links valid for 8 hours: [{ id, name, path, size, created_at, url }].
    // Admins and the script's hosts; anyone else gets [].
    async scriptFiles(gameId) {
      if (!session) return [];
      const rows = await request(`/rest/v1/script_files?game_id=eq.${encodeURIComponent(gameId)}&select=id,name,path,size,created_at&order=created_at.asc,id.asc`, { admin: true });
      if (!rows.length) return [];
      const signed = await storage(`/object/sign/${SCRIPT_BUCKET}`, { method: "POST", admin: true, json: { expiresIn: 28800, paths: rows.map((r) => r.path) } });
      const url = new Map((signed || []).filter((s) => s.signedURL).map((s) => [s.path, `${base}/storage/v1${s.signedURL}`]));
      return rows.map((r) => ({ ...r, url: url.get(r.path) || null }));
    },
    // Admins: uploads a PDF or picture under a random name and records the name to show (the file's own name if empty).
    async uploadScriptFile(gameId, file, name) {
      if (!file) throw Object.assign(new Error("No file"), { code: "rulebook-none" });
      const head = await file.slice(0, 12).arrayBuffer().then((b) => new Uint8Array(b)).catch(() => new Uint8Array());
      const starts = (...bytes) => bytes.every((x, i) => head[i] === x);
      const kind =
        file.type === "application/pdf" || /\.pdf$/i.test(file.name || "") || starts(0x25, 0x50, 0x44, 0x46) ? ["pdf", "application/pdf"]
        : file.type === "image/png" || starts(0x89, 0x50, 0x4e, 0x47) ? ["png", "image/png"]
        : file.type === "image/webp" || (starts(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57) ? ["webp", "image/webp"]
        : file.type === "image/jpeg" || starts(0xff, 0xd8, 0xff) ? ["jpg", "image/jpeg"]
        : null;
      if (!kind) throw Object.assign(new Error("Not a PDF or picture"), { code: "script-bad-type" });
      if (file.size > RULEBOOK_MAX) throw Object.assign(new Error("Too big"), { code: "rulebook-too-big" });
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      const path = `${gameId}/${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}.${kind[0]}`;
      await storage(`/object/${SCRIPT_BUCKET}/${path}`, { method: "POST", admin: true, body: file, headers: { "Content-Type": kind[1] } });
      const label = (String(name || "").trim() || String(file.name || "").replace(/\.[^.]+$/, "").trim() || kind[0].toUpperCase()).slice(0, 120);
      try {
        await request("/rest/v1/script_files", { method: "POST", admin: true, prefer: "return=minimal", body: { game_id: gameId, name: label, path, size: file.size } });
      } catch (err) {
        await storage(`/object/${SCRIPT_BUCKET}/${path}`, { method: "DELETE", admin: true }).catch(() => {});
        throw err;
      }
    },
    async deleteScriptFile(file) {
      await storage(`/object/${SCRIPT_BUCKET}/${file.path}`, { method: "DELETE", admin: true }).catch(() => {}); // already gone is fine
      await adminDelete("script_files", file.id);
    },
    history: (gameId, limit = 10) =>
      request(`/rest/v1/loans?game_id=eq.${encodeURIComponent(gameId)}&order=loaned_at.desc&limit=${limit}&select=${LOAN_FIELDS}`),
    // loanedAt: an ISO timestamp to backdate the loan; leave it out for "now".
    async lend(gameId, borrower, dueDate, quantity = 1, loanedAt = null) {
      const rows = await request("/rest/v1/loans", {
        method: "POST",
        admin: true,
        prefer: "return=representation",
        body: { game_id: gameId, borrower, due_date: dueDate || null, quantity, ...(loanedAt ? { loaned_at: loanedAt } : {}) },
      });
      return rows[0];
    },
    // Score records (table game_scores), newest first. Anyone can read and save; only admins can change or delete.
    scores: (gameId, limit = 500) =>
      request(`/rest/v1/game_scores?game_id=eq.${encodeURIComponent(gameId)}&order=played_at.desc&limit=${limit}` +
        "&select=id,game_id,played_at,played_on,details,target,players,rounds,winner,top_score,round_count,pending"),
    // record: { game_id, target, players: [{ name, total }], rounds: [[{ s, b, f }, ...], ...], winner, top_score, round_count }
    async saveScore(record) {
      const rows = await request("/rest/v1/game_scores", { method: "POST", prefer: "return=representation", body: record });
      return rows[0];
    },
    // changes: any of { played_on, details, target, players, rounds, winner, top_score, round_count }
    async updateScore(id, changes) {
      const rows = await request(`/rest/v1/game_scores?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        admin: true,
        prefer: "return=representation",
        body: changes,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing updated"), { code: "nothing-updated" });
      return rows[0];
    },
    async deleteScore(id) {
      const rows = await request(`/rest/v1/game_scores?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        admin: true,
        prefer: "return=representation",
      });
      if (!rows.length) throw Object.assign(new Error("Nothing deleted"), { code: "nothing-updated" });
    },
    // ---------- events and sign-ups (events.html) ----------
    // The different people coming to an event (e: an event with event_tables[].event_players[].name and
    // event_staff[].staff_id), organizers (负责人) first: [{ name, staff, tables: [table ids], players: [sign-up ids] }]. Not seats: someone at
    // two tables is listed once (same name, ignoring case and spaces), and an organizer who also joined a table is
    // listed once too. When an organizer's name is hidden (visitors, past events) they are still listed, with name null.
    attendees(e) {
      const key = (name) => String(name || "").trim().toLowerCase();
      const who = new Map();
      for (const s of e.event_staff || []) {
        const name = s.staff && s.staff.name;
        who.set(name ? "n:" + key(name) : "s:" + s.staff_id, { name: name || null, staff: true, tables: [], players: [] });
      }
      for (const t of e.event_tables || [])
        for (const p of t.event_players || []) {
          const k = p.name != null ? "n:" + key(p.name) : "p:" + p.id;
          if (!who.has(k)) who.set(k, { name: p.name ?? null, staff: false, tables: [], players: [] });
          const a = who.get(k);
          if (!a.tables.includes(t.id)) a.tables.push(t.id);
          a.players.push(p.id);
        }
      return [...who.values()];
    },
    // How many are coming: the different people above plus the friends an admin added (extra_people) who didn't sign up.
    headcount(e) {
      return this.attendees(e).length + (e.extra_people || 0);
    },
    // Every event with its tables and how many joined each: [{ id, title, event_date, start_time, end_time, location, description,
    // event_tables: [{ id, on_site, max_players, event_players: [{ id, name }] }], event_staff: [{ staff_id, staff: { name } }], extra_people }], soonest first.
    // With fromDay ("YYYY-MM-DD"): only events on that day or later (today's events count as current).
    events: (fromDay) =>
      request("/rest/v1/events?order=event_date.asc,start_time.asc.nullsfirst,id.asc" + (fromDay ? `&event_date=gte.${fromDay}` : "") +
        "&select=id,title,event_date,start_time,end_time,location,extra_people,cancelled,description,event_tables(id,game_id,game_name,on_site,max_players,event_players(id,name)),event_staff(staff_id,staff(name))"),
    // One page of past events (before beforeDay), most recent first: { rows, total }. limit 0 just counts them.
    pastEvents: (beforeDay, offset = 0, limit = 10) =>
      request(`/rest/v1/events?event_date=lt.${beforeDay}&order=event_date.desc,start_time.desc.nullslast,id.desc&offset=${offset}&limit=${limit}` +
        "&select=id,title,event_date,start_time,end_time,location,extra_people,cancelled,description,event_tables(id,game_id,game_name,on_site,max_players,event_players(id,name)),event_staff(staff_id,staff(name))", { withCount: true }),
    // The next upcoming events (from `fromDay`, "YYYY-MM-DD"), with their tables and main organizer, for the home page.
    upcomingEvents: (fromDay, limit = 2) =>
      request(`/rest/v1/events?event_date=gte.${fromDay}&order=event_date.asc,start_time.asc.nullsfirst,id.asc&limit=${limit}` +
        "&select=id,title,event_date,start_time,end_time,location,extra_people,cancelled,event_tables(id,event_players(id,name)),event_staff(staff_id,is_lead,sort,staff(name))"),
    // One event with its tables, players and organizers, or null. Organizers are null for visitors once the event is
    // over (see the staff policy in schema.sql).
    async event(id) {
      const rows = await request(`/rest/v1/events?id=eq.${encodeURIComponent(id)}` +
        "&select=id,title,event_date,start_time,end_time,location,extra_people,cancelled,map_url,description," +
        "event_tables(id,game_id,game_name,on_site,max_players,note,created_at,start_time,host_player,event_players(id,name,joined_at,note)," +
        "event_games(id,score_id,started_at,game_scores(id,players,winner,top_score,pending,details)))," +
        "event_staff(staff_id,is_lead,sort,staff(id,name,phone,wechat,xhs,wechat_qr,xhs_qr))", { admin: "ifSignedIn" });
      const ev = rows[0] || null;
      if (ev) {
        ev.event_staff = (ev.event_staff || []).sort((a, b) => b.is_lead - a.is_lead || a.sort - b.sort);
        // Earliest start first; tables without a start time after those, in the order they were opened.
        ev.event_tables.sort(
          (a, b) => (a.start_time == null) - (b.start_time == null) || (a.start_time || "").localeCompare(b.start_time || "") ||
            a.created_at.localeCompare(b.created_at) || a.id - b.id
        );
        for (const t of ev.event_tables) {
          t.event_players.sort((a, b) => a.joined_at.localeCompare(b.joined_at) || a.id - b.id);
          // Games played at the table (对局), first one first; a game whose record was deleted is left out.
          t.event_games = (t.event_games || []).filter((g) => g.game_scores).sort((a, b) => a.id - b.id);
        }
      }
      return ev;
    },
    // fields: { title, event_date, start_time, end_time, location, map_url, description, cancelled }. With an id it changes that event. Admins only.
    async saveEvent(fields, id = null) {
      const rows = await request(id ? `/rest/v1/events?id=eq.${encodeURIComponent(id)}` : "/rest/v1/events", {
        method: id ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body: fields,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    deleteEvent: (id) => adminDelete("events", id),
    // Friends who come without signing up (a whole number, 0–200). Admins only.
    setExtraPeople: (id, n) => HVLoans.saveEvent({ extra_people: n }, id),
    // table: { game_id, game_name, on_site, max_players, note, start_time ("HH:MM" or null) }. Returns { table_id, player_id }.
    // user: admins only, the player account this sign-up is for (left out when there is none).
    // seat false (admins): an empty table for anyone to join; nobody is seated.
    // contact: { phone, wechat } for a sign-up without a saved account contact (left out otherwise).
    // note: the player's own note, shown under their name ("" for none).
    openTable: (eventId, table, name, token, user = null, seat = true, contact = null, note = "") =>
      request("/rest/v1/rpc/open_event_table", {
        method: "POST",
        admin: "ifSignedIn",
        body: {
          p_event: eventId,
          p_game_id: table.game_id || null,
          p_game_name: table.game_name,
          p_on_site: Boolean(table.on_site),
          p_max_players: table.max_players || null,
          p_note: table.note || "",
          p_name: name,
          p_token: token,
          p_start_time: table.start_time || null,
          ...(user ? { p_user: user } : {}),
          ...(seat ? {} : { p_seat: false }),
          ...(contact ? { p_phone: contact.phone || "", p_wechat: contact.wechat || "" } : {}),
          ...(note ? { p_player_note: note } : {}),
        },
      }),
    // Changes a table's start time ("HH:MM" or null), note and max players (a number, or null for no limit) as its
    // current host. Returns false if this browser isn't the host.
    setTableTime: (tableId, token, time, note, max) =>
      request("/rest/v1/rpc/set_event_table_time", {
        method: "POST",
        admin: "ifSignedIn",
        body: { p_table: tableId, p_token: token, p_start_time: time || null, p_note: note ?? "", p_max_players: max ?? null, p_set_max: true },
      }),
    // Deletes a table this browser (or signed-in account) is the host of. Returns false if it isn't.
    deleteOwnTable: (tableId, token) =>
      request("/rest/v1/rpc/delete_event_table", { method: "POST", admin: "ifSignedIn", body: { p_table: tableId, p_token: token } }),
    // Returns the new player id.
    // user: admins only, the player account this sign-up is for (left out when there is none).
    joinTable: (tableId, name, token, user = null, contact = null, note = "") =>
      request("/rest/v1/rpc/join_event_table", {
        method: "POST",
        admin: "ifSignedIn",
        body: {
          p_table: tableId,
          p_name: name,
          p_token: token,
          ...(user ? { p_user: user } : {}),
          ...(contact ? { p_phone: contact.phone || "", p_wechat: contact.wechat || "" } : {}),
          ...(note ? { p_player_note: note } : {}),
        },
      }),
    // Changes a sign-up's own note ("" clears it): this browser's or account's sign-up, or any as an admin. Returns true if it worked.
    setPlayerNote: (playerId, token, note) =>
      request("/rest/v1/rpc/set_event_player_note", { method: "POST", admin: "ifSignedIn", body: { p_player: playerId, p_token: token, p_note: note } }),
    // Admins only: check-ins (报名打卡) at an event: [{ player_id, attendance: "present" | "absent" }] (the rest aren't checked in).
    attendance: (eventId) => request("/rest/v1/rpc/admin_event_attendance", { method: "POST", admin: true, body: { p_event: eventId } }),
    // Admins only: status "present", "absent" or "" (not checked in).
    setAttendance: (playerId, status) =>
      request("/rest/v1/rpc/admin_set_attendance", { method: "POST", admin: true, body: { p_player: playerId, p_status: status || "" } }),
    // Returns true if this browser's sign-up was removed. A host can name the player who takes over (nextId);
    // without one, the next person who joined does.
    leaveTable: (playerId, token, nextId) =>
      request("/rest/v1/rpc/leave_event_table", {
        method: "POST",
        admin: "ifSignedIn",
        body: nextId ? { p_player: playerId, p_token: token, p_next: nextId } : { p_player: playerId, p_token: token },
      }),
    // ---------- werewolf judge rooms (werewolf.html): what the players' screen shows ----------
    // Opens a room for this browser's secret. Returns its 6-character code.
    werewolfOpen: (token) => request("/rest/v1/rpc/werewolf_room_open", { method: "POST", body: { p_token: token } }),
    // The judge's phone sends the public state. Returns false if the room is gone or isn't this browser's.
    werewolfSet: (code, token, state) =>
      request("/rest/v1/rpc/werewolf_room_set", { method: "POST", body: { p_code: code, p_token: token, p_state: state } }),
    // Anyone with the code: { state, updated_at }, or null.
    werewolfGet: (code) => request("/rest/v1/rpc/werewolf_room_get", { method: "POST", body: { p_code: code } }),
    // ---------- games played at an event table (对局) ----------
    // The host (or an admin) starts a game on the day: saved at once as a game record with the chosen players
    // (playerIds; all of the table's players when left out) and no scores yet, under recordGame (the base game of an
    // expansion; default: the table's game). Returns the record id.
    startGame: (tableId, token, playerIds, recordGame) =>
      request("/rest/v1/rpc/start_event_game", { method: "POST", admin: "ifSignedIn", body: { p_table: tableId, p_token: token, p_players: playerIds || null, p_record_game: recordGame || null } }),
    // The host, an admin, or a signed-in player in that game: one whole number per player, in the record's order (their
    // score, or 1 / 0 for won / lost); teams: each player's side; details: { mode, winTeam, won, score } (see schema.sql).
    // Returns false if this browser / account may not.
    // fields: optional choices per player, e.g. [{ role: "merlin" }, …] ("" takes one away); left out when null.
    setGameScores: (scoreId, token, totals, teams, details, fields = null) =>
      request("/rest/v1/rpc/set_event_game_scores", {
        method: "POST",
        admin: "ifSignedIn",
        body: { p_score: scoreId, p_token: token, p_totals: totals, p_teams: teams || null, p_details: details || null, ...(fields ? { p_fields: fields } : {}) },
      }),
    // The host or an admin, while no scores are in. Returns false if it isn't possible.
    cancelGame: (scoreId, token) =>
      request("/rest/v1/rpc/cancel_event_game", { method: "POST", admin: "ifSignedIn", body: { p_score: scoreId, p_token: token } }),
    // The host or an admin adds someone to the table by name (and to the game scoreId, if its scores aren't in yet).
    // Returns the new player id.
    addTablePlayer: (tableId, token, name, scoreId) =>
      request("/rest/v1/rpc/add_event_table_player", { method: "POST", admin: "ifSignedIn", body: { p_table: tableId, p_token: token, p_name: name, p_score: scoreId || null } }),
    // ---------- event wishes (期望活动) ----------
    // Most "+1" votes first, then newest: [{ id, name, title, description, status: "open" | "adopted" | "rejected",
    // votes, created_at, admin_note, event_id, event: { id, title, event_date } | null }]. Optional limit. event_id is the
    // event the wish became (关联活动); before schema.sql adds that column the list still loads, without it.
    async wishes(limit) {
      const tail = "&order=votes.desc,created_at.desc,id.desc" + (limit ? `&limit=${limit}` : "");
      const cols = "id,name,title,description,status,votes,created_at,admin_note";
      try {
        return await request(`/rest/v1/event_wishes?select=${cols},event_id,event:events(id,title,event_date)${tail}`);
      } catch {
        return request(`/rest/v1/event_wishes?select=${cols}${tail}`);
      }
    },
    // Admins: link a wish to an event (关联活动; it becomes 已采纳), or with wishId null unlink whatever wish that event had.
    // One wish per event.
    async linkWishEvent(eventId, wishId) {
      await request(`/rest/v1/event_wishes?event_id=eq.${encodeURIComponent(eventId)}`, { method: "PATCH", admin: true, body: { event_id: null } });
      if (wishId) {
        const rows = await request(`/rest/v1/event_wishes?id=eq.${encodeURIComponent(wishId)}&select=id`, {
          method: "PATCH", admin: true, prefer: "return=representation", body: { event_id: Number(eventId), status: "adopted" },
        });
        if (!rows.length) throw Object.assign(new Error("Nothing updated"), { code: "nothing-updated" });
      }
    },
    unlinkWish: (wishId) =>
      request(`/rest/v1/event_wishes?id=eq.${encodeURIComponent(wishId)}`, { method: "PATCH", admin: true, body: { event_id: null } }),
    // ---------- Avalon rooms (avalon-room.html, 阿瓦隆开房) ----------
    // Create and act need a signed-in player. Create returns the 4-digit room number; view and act return what this player may see of
    // the room (see avalon_room_view in schema.sql), or null when there is no such room.
    avRoomCreate: (name, settings) =>
      request("/rest/v1/rpc/avalon_room_create", { method: "POST", admin: true, body: { p_name: name, p_settings: settings } }),
    // as: an admin looks at the room as one of the simulated players (模拟玩家; their seat number).
    // Anyone may look (signed-out visitors watch); the account is sent when signed in.
    avRoomView: (code, as = null) => request("/rest/v1/rpc/avalon_room_view", { method: "POST", admin: "ifSignedIn", body: { p_code: code, p_as: as } }),
    avRoomAct: (code, action, args = {}) =>
      request("/rest/v1/rpc/avalon_room_act", { method: "POST", admin: true, body: { p_code: code, p_action: action, p_args: args } }),
    // Anyone (the browser's secret, and the account when signed in, let them change or delete it later). Returns the new id.
    addWish: (name, title, description, token) =>
      request("/rest/v1/rpc/add_event_wish", { method: "POST", admin: "ifSignedIn", body: { p_name: name, p_title: title, p_description: description, p_token: token } }),
    // The person who suggested it. Return false if this browser / account didn't suggest it.
    updateWish: (id, name, title, description, token) =>
      request("/rest/v1/rpc/update_event_wish", { method: "POST", admin: "ifSignedIn", body: { p_wish: id, p_token: token, p_name: name, p_title: title, p_description: description } }),
    deleteOwnWish: (id, token) =>
      request("/rest/v1/rpc/delete_event_wish", { method: "POST", admin: "ifSignedIn", body: { p_wish: id, p_token: token } }),
    // "我也想参加 +1": adds this browser's / account's vote, or takes it back. Returns { voted, votes }.
    toggleWishVote: (id, token) =>
      request("/rest/v1/rpc/toggle_event_wish_vote", { method: "POST", admin: "ifSignedIn", body: { p_wish: id, p_token: token } }),
    // Which wishes this browser / account suggested and voted for: { mine: [ids], voted: [ids] }.
    wishState: (token) => request("/rest/v1/rpc/my_event_wish_state", { method: "POST", admin: "ifSignedIn", body: { p_token: token } }),
    // Admins: adopt ("adopted"), decline ("rejected") or undecided again ("open"), or delete. note: the admins' note
    // (shown in red; left as it is when not given).
    async setWishStatus(id, status, note) {
      const body = status ? { status } : {};
      if (note != null) body.admin_note = String(note).trim().slice(0, 300);
      const rows = await request(`/rest/v1/event_wishes?id=eq.${encodeURIComponent(id)}&select=id`, { method: "PATCH", admin: true, prefer: "return=representation", body });
      if (!rows.length) throw Object.assign(new Error("Nothing updated"), { code: "nothing-updated" });
    },
    deleteWish: (id) => adminDelete("event_wishes", id),
    // ---------- polls on event wishes (期望活动投票) ----------
    // [{ id, wish_id, question, options: [text], allow_other, multi, closed, created_at }], oldest first.
    wishPolls: () => request("/rest/v1/event_wish_polls?select=id,wish_id,question,options,allow_other,multi,closed,created_at&order=id.asc"),
    // [{ poll, voters, counts: [n per option], other_count, others: [text], mine: { choices, other } | null }].
    wishPollResults: () => request("/rest/v1/rpc/event_wish_poll_results", { method: "POST", admin: "ifSignedIn", body: {} }),
    // Signed-in players. choices: option indexes; other: the "其他" text. No choices and no text takes the answer back.
    answerWishPoll: (id, choices, other) =>
      request("/rest/v1/rpc/answer_event_wish_poll", { method: "POST", admin: true, body: { p_poll: id, p_choices: choices, p_other: other || "" } }),
    // Admins. fields: { wish_id (new only), question, options, allow_other, multi, closed }. With an id it changes that one.
    async saveWishPoll(fields, id = null) {
      const rows = await request(id ? `/rest/v1/event_wish_polls?id=eq.${encodeURIComponent(id)}&select=id` : "/rest/v1/event_wish_polls?select=id", {
        method: id ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body: fields,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    deleteWishPoll: (id) => adminDelete("event_wish_polls", id),
    // ---------- announcements (滚动通告, js/announce.js) ----------
    // Current ones for `today` ("YYYY-MM-DD", the visitor's own day): [{ id, body, starts_on, ends_on }], in order.
    announcements: (today) =>
      request(`/rest/v1/announcements?select=id,body,starts_on,ends_on&starts_on=lte.${today}&ends_on=gte.${today}&order=starts_on.asc,id.asc`),
    // Admins: every announcement, newest end first (past ones too).
    allAnnouncements: () => request("/rest/v1/announcements?select=id,body,starts_on,ends_on,created_at&order=ends_on.desc,id.desc", { admin: true }),
    // Admins. fields: { body, starts_on, ends_on }. With an id it changes that one.
    async saveAnnouncement(fields, id = null) {
      const rows = await request(id ? `/rest/v1/announcements?id=eq.${encodeURIComponent(id)}&select=id` : "/rest/v1/announcements?select=id", {
        method: id ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body: fields,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    deleteAnnouncement: (id) => adminDelete("announcements", id),
    // ---------- game wishes (想玩桌游, wishgames.html) ----------
    // Most "+1" first, then newest: [{ id, name, title, description, photo, status: "open" | "watching" | "buying" |
    // "rejected" | "bought", admin_note, votes, created_at, status_at }].
    gameWishes: (limit) =>
      request("/rest/v1/game_wishes?select=id,name,title,description,photo,status,admin_note,votes,created_at,status_at&order=votes.desc,created_at.desc,id.desc" + (limit ? `&limit=${limit}` : "")),
    addGameWish: (fields, token) =>
      request("/rest/v1/rpc/add_game_wish", { method: "POST", admin: "ifSignedIn", body: { p_name: fields.name, p_title: fields.title, p_description: fields.description, p_photo: fields.photo || "", p_token: token } }),
    // The person who suggested it. Returns false if this browser / account didn't.
    updateGameWish: (id, fields, token) =>
      request("/rest/v1/rpc/update_game_wish", { method: "POST", admin: "ifSignedIn", body: { p_wish: id, p_token: token, p_name: fields.name, p_title: fields.title, p_description: fields.description, p_photo: fields.photo || "" } }),
    deleteOwnGameWish: (id, token) => request("/rest/v1/rpc/delete_game_wish", { method: "POST", admin: "ifSignedIn", body: { p_wish: id, p_token: token } }),
    toggleGameWishVote: (id, token) => request("/rest/v1/rpc/toggle_game_wish_vote", { method: "POST", admin: "ifSignedIn", body: { p_wish: id, p_token: token } }),
    gameWishState: (token) => request("/rest/v1/rpc/my_game_wish_state", { method: "POST", admin: "ifSignedIn", body: { p_token: token } }),
    // Admins: status ("open" | "watching" | "buying" | "rejected" | "bought"; null keeps it) and/or the note.
    async setGameWishStatus(id, status, note) {
      const body = status ? { status } : {};
      if (note != null) body.admin_note = String(note).trim().slice(0, 300);
      const rows = await request(`/rest/v1/game_wishes?id=eq.${encodeURIComponent(id)}&select=id`, { method: "PATCH", admin: true, prefer: "return=representation", body });
      if (!rows.length) throw Object.assign(new Error("Nothing updated"), { code: "nothing-updated" });
    },
    deleteGameWish: (id) => adminDelete("game_wishes", id),
    // A wish's photo (a JPEG/PNG/WebP blob, already made small) under a random name in the public bucket.
    // Signed-in players only; they can delete their own photos again (deleteWishPhoto), admins any.
    async uploadWishPhoto(blob) {
      const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      const name = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("") + "." + ext;
      await storage(`/object/${WISH_PHOTO_BUCKET}/${name}`, {
        method: "POST",
        admin: true,
        body: blob,
        headers: { "Content-Type": blob.type || "image/jpeg", "cache-control": "max-age=31536000" },
      });
      return name;
    },
    deleteWishPhoto: (name) => storage(`/object/${WISH_PHOTO_BUCKET}/${encodeURIComponent(name)}`, { method: "DELETE", admin: true }),
    wishPhotoUrl: (name) => `${base}/storage/v1/object/public/${WISH_PHOTO_BUCKET}/${encodeURIComponent(name)}`,
    // Admins: make another player at the table its host. Returns false if that player isn't at the table (any more).
    setTableHost: (tableId, playerId) =>
      request("/rest/v1/rpc/set_event_table_host", { method: "POST", admin: true, body: { p_table: tableId, p_player: playerId } }),
    // Admins: change a table (any of { game_name, on_site, max_players, note }), remove a table or one player.
    async updateTable(id, changes) {
      const rows = await request(`/rest/v1/event_tables?id=eq.${encodeURIComponent(id)}&select=id`, {
        method: "PATCH",
        admin: true,
        prefer: "return=representation",
        body: changes,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing updated"), { code: "nothing-updated" });
    },
    deleteTable: (id) => adminDelete("event_tables", id),
    removePlayer: (id) => adminDelete("event_players", id),
    // ---------- event organizers (负责人), admins only ----------
    staffList: () => request(`/rest/v1/staff?select=${STAFF_FIELDS}&order=name.asc,id.asc`, { admin: true }),
    // fields: { name, phone, wechat, xhs, wechat_qr, xhs_qr }. With an id it changes that person.
    async saveStaff(fields, id = null) {
      const rows = await request(id ? `/rest/v1/staff?id=eq.${encodeURIComponent(id)}&select=${STAFF_FIELDS}` : `/rest/v1/staff?select=${STAFF_FIELDS}`, {
        method: id ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body: fields,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    deleteStaff: (id) => adminDelete("staff", id),
    // Event templates (a saved name, description, times, place and map link), admins only.
    templates: () => request("/rest/v1/event_templates?select=id,title,description,start_time,end_time,location,map_url&order=title.asc,id.asc", { admin: true }),
    // fields: { title, description, start_time, end_time, location, map_url }. With an id it replaces that template.
    async saveTemplate(fields, id = null) {
      const body = id ? { ...fields, updated_at: new Date().toISOString() } : fields;
      const rows = await request(id ? `/rest/v1/event_templates?id=eq.${encodeURIComponent(id)}&select=id,title,description,start_time,end_time,location,map_url` : "/rest/v1/event_templates?select=id,title,description,start_time,end_time,location,map_url", {
        method: id ? "PATCH" : "POST",
        admin: true,
        prefer: "return=representation",
        body,
      });
      if (!rows.length) throw Object.assign(new Error("Nothing saved"), { code: "nothing-updated" });
      return rows[0];
    },
    deleteTemplate: (id) => adminDelete("event_templates", id),
    // One main organizer and the deputies (in order) for an event.
    setEventStaff: (eventId, leadId, deputyIds) =>
      request("/rest/v1/rpc/set_event_staff", { method: "POST", admin: true, body: { p_event: eventId, p_lead: leadId, p_deputies: deputyIds } }),
    // QR code pictures in the public "staff-qr" bucket, under random names. Returns the stored name.
    async uploadQr(blob) {
      const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      const name = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("") + "." + ext;
      await storage(`/object/${QR_BUCKET}/${name}`, {
        method: "POST",
        admin: true,
        body: blob,
        headers: { "Content-Type": blob.type || "image/jpeg", "cache-control": "max-age=31536000" },
      });
      return name;
    },
    deleteQr: (name) => storage(`/object/${QR_BUCKET}/${encodeURIComponent(name)}`, { method: "DELETE", admin: true }),
    qrUrl: (name) => `${base}/storage/v1/object/public/${QR_BUCKET}/${encodeURIComponent(name)}`,
    async returnLoan(loanId) {
      const rows = await request(`/rest/v1/loans?id=eq.${encodeURIComponent(loanId)}&returned_at=is.null`, {
        method: "PATCH",
        admin: true,
        prefer: "return=representation",
        body: { returned_at: new Date().toISOString() },
      });
      // No row back means it was already returned, or this account isn't an admin.
      if (!rows.length) throw Object.assign(new Error("Nothing updated"), { code: "nothing-updated" });
      return rows[0];
    },
  };
})();
