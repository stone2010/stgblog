/* STGBLOG 游戏共享账号模块 —— 与主站 stgblog_user / stgblog_session / E2EE 密钥完全互通 */
(function (global) {
  "use strict";
  const SB_URL = "https://dbtdguasdbmlzpodfeht.supabase.co";
  const SB_KEY = "sb_publishable_skyyIapm1MfIpT5R5NcleQ_-reVf604";
  const SESSION_KEY = "stgblog_session";
  const USER_KEY = "stgblog_user";
  const listeners = new Set();

  function getToken() { try { return localStorage.getItem(SESSION_KEY) || ""; } catch { return ""; } }
  function setToken(t) { try { if (t) localStorage.setItem(SESSION_KEY, t); else localStorage.removeItem(SESSION_KEY); } catch {} }
  function getStoredUser() {
    try { return JSON.parse(localStorage.getItem(USER_KEY) || "null"); } catch { return null; }
  }
  function setStoredUser(u) {
    try { if (u) localStorage.setItem(USER_KEY, JSON.stringify(u)); else localStorage.removeItem(USER_KEY); } catch {}
  }
  function getUser() {
    const tok = getToken(), u = getStoredUser();
    if (!tok || !u || !u.username) return null;
    return u;
  }
  function emitChange() {
    const u = getUser();
    listeners.forEach(fn => { try { fn(u); } catch (e) { console.warn(e); } });
    try { window.dispatchEvent(new CustomEvent("stgauth:change", { detail: { user: u } })); } catch {}
  }
  function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  window.addEventListener("storage", e => {
    if (e.key === USER_KEY || e.key === SESSION_KEY) emitChange();
  });

  async function rpc(fn, args) {
    const headers = {
      "apikey": SB_KEY,
      "Authorization": "Bearer " + SB_KEY,
      "Content-Type": "application/json",
    };
    const tok = getToken();
    if (tok) headers["x-stgblog-session"] = tok;
    const res = await fetch(SB_URL + "/rest/v1/rpc/" + fn, { method: "POST", headers, body: JSON.stringify(args || {}) });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!res.ok) {
      const msg = (body && (body.message || body.error_description || body.error || body.msg)) || text || ("HTTP " + res.status);
      throw new Error(String(msg));
    }
    return body;
  }
  async function fetchUserPubkey(username) {
    const tok = getToken();
    const headers = { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY };
    if (tok) headers["x-stgblog-session"] = tok;
    const r = await fetch(SB_URL + "/rest/v1/users?username=eq." + encodeURIComponent(username) + "&select=pubkey", { headers });
    if (!r.ok) return null;
    const arr = await r.json();
    return arr && arr[0] ? arr[0].pubkey : null;
  }
  async function saveUserPubkey(username, pubkeyStr) {
    const tok = getToken();
    const headers = {
      "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY, "Content-Type": "application/json", "Prefer": "return=minimal"
    };
    if (tok) headers["x-stgblog-session"] = tok;
    await fetch(SB_URL + "/rest/v1/users?username=eq." + encodeURIComponent(username), { method: "PATCH", headers, body: JSON.stringify({ pubkey: pubkeyStr }) });
  }

  // ── E2EE 密钥工具（与主站 src/crypto.js 完全一致） ──
  const EC_PARAMS = { name: "ECDH", namedCurve: "P-256" };
  function bufToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }
  function base64ToBuf(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  async function generateKeyPair() {
    const kp = await crypto.subtle.generateKey(EC_PARAMS, true, ["deriveKey", "deriveBits"]);
    return { publicKey: await crypto.subtle.exportKey("jwk", kp.publicKey), privateKey: await crypto.subtle.exportKey("jwk", kp.privateKey) };
  }
  async function getOrCreateKeyPair(username) {
    const stored = localStorage.getItem("stgblog_keys_" + username);
    if (stored) { try { const p = JSON.parse(stored); if (p && p.publicKey && p.privateKey) return p; } catch {} }
    const kp = await generateKeyPair();
    localStorage.setItem("stgblog_keys_" + username, JSON.stringify(kp));
    return kp;
  }
  async function deriveWrappingKey(username, password) {
    const saltRaw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("stgblog:v1:" + username));
    const salt = saltRaw.slice(0, 16);
    const baseKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" },
      baseKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
    );
  }
  async function createKeyBackup(username, password, privateKeyJwk) {
    try {
      const wrapKey = await deriveWrappingKey(username, password);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrapKey, new TextEncoder().encode(JSON.stringify(privateKeyJwk)));
      return "v1." + bufToBase64(iv) + "." + bufToBase64(ct);
    } catch { return null; }
  }
  async function restoreKeyBackup(username, password, blob) {
    try {
      if (!blob || typeof blob !== "string") return null;
      const parts = blob.split(".");
      if (parts.length !== 3 || parts[0] !== "v1") return null;
      const wrapKey = await deriveWrappingKey(username, password);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64ToBuf(parts[1]) }, wrapKey, base64ToBuf(parts[2]));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch { return null; }
  }
  function parsePubkeyRecord(pubkeyStr) {
    if (!pubkeyStr) return null;
    try {
      const obj = JSON.parse(pubkeyStr);
      if (obj && obj.pub && obj.pub.kty) return obj;
      if (obj && obj.kty) return { pub: obj };
      if (obj && typeof obj.pub === "string") return { pub: JSON.parse(obj.pub), encPriv: obj.encPriv || null };
      return null;
    } catch { return null; }
  }
  function generateHash() {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const buf = new Uint8Array(10);
    crypto.getRandomValues(buf);
    let s = "STG-";
    for (let i = 0; i < 10; i++) s += chars.charAt(buf[i] % chars.length);
    return s;
  }

  function friendlyAuthError(msg) {
    msg = String(msg || "");
    if (/用户名已存在|duplicate key|unique constraint/i.test(msg)) return "该用户名已被注册，换一个试试";
    if (/保留/.test(msg)) return "该用户名不可用，请换一个";
    if (/过于频繁|rate/i.test(msg)) return "操作过于频繁，请稍后再试";
    if (/用户名格式/.test(msg)) return "用户名格式不合法（3-20 位中英文、数字或下划线）";
    if (/密码至少/.test(msg)) return "密码至少 6 位";
    if (/会话无效/.test(msg)) return "登录状态已过期，请重新登录";
    return msg || "请求失败，请稍后重试";
  }
  async function buildUserInfo(base) {
    let ident = null;
    try { const id = await rpc("auth_identity", {}); if (id && id.ok) ident = id; } catch {}
    return {
      username: (ident && ident.username) || base.username,
      hash_id: base.hash_id || (ident && ident.hash_id) || "",
      bio: base.bio || (ident && ident.bio) || "",
      user_no: (ident && ident.user_no) ?? null,
      is_admin: !!(ident && ident.is_admin),
      username_changed_at: (ident && ident.username_changed_at) || null
    };
  }

  async function login(name, pass) {
    name = String(name || "").trim(); pass = String(pass || "").trim();
    if (!name || !pass) return { error: "请输入用户名和密码" };
    try {
      const data = await rpc("secure_login", { p_username: name, p_password: pass });
      if (!data || !data.length) return { error: "用户名或密码错误" };
      const userData = data[0];
      setToken(userData.session_token || null);
      // 同步端到端密钥，保证回主站不被密钥一致性检查踢出
      if (window.crypto && crypto.subtle) {
        try {
          const pkRaw = await fetchUserPubkey(name);
          const dbRecord = parsePubkeyRecord(pkRaw);
          let finalKeys;
          if (dbRecord && dbRecord.encPriv) {
            const restoredPriv = await restoreKeyBackup(name, pass, dbRecord.encPriv);
            if (!restoredPriv) {
              setToken(null);
              return { error: "无法用当前密码恢复加密密钥，请确认密码正确后再登录" };
            }
            finalKeys = { publicKey: dbRecord.pub, privateKey: restoredPriv };
          } else {
            const localKeys = await getOrCreateKeyPair(name);
            const encPriv = await createKeyBackup(name, pass, localKeys.privateKey);
            finalKeys = localKeys;
            const dbPubStr = JSON.stringify({ pub: finalKeys.publicKey, ...(encPriv ? { encPriv } : {}) });
            await saveUserPubkey(name, dbPubStr);
          }
          localStorage.setItem("stgblog_keys_" + name, JSON.stringify(finalKeys));
        } catch (e) {
          setToken(null);
          return { error: "密钥同步失败，请稍后重试" };
        }
      }
      const u = await buildUserInfo(userData);
      setStoredUser(u);
      emitChange();
      return { ok: true, user: u };
    } catch (e) {
      return { error: friendlyAuthError(e.message) };
    }
  }

  async function register(name, pass) {
    name = String(name || "").trim(); pass = String(pass || "");
    if (!/^[\u4e00-\u9fa5A-Za-z0-9_]{3,20}$/.test(name)) return { error: "用户名 3-20 位（中英文、数字或下划线）" };
    if (pass.length < 6) return { error: "密码至少 6 位" };
    if (!/^[0-9]+$/.test(String(pass))) { /* 允许任意密码字符，仅校验长度 */ }
    try {
      let pubkeyPayload = "";
      if (window.crypto && crypto.subtle) {
        const kp = await getOrCreateKeyPair(name);
        const encPriv = await createKeyBackup(name, pass, kp.privateKey);
        pubkeyPayload = JSON.stringify({ pub: kp.publicKey, ...(encPriv ? { encPriv } : {}) });
      }
      const data = await rpc("secure_register", {
        p_username: name, p_password: pass, p_hash_id: generateHash(), p_pubkey: pubkeyPayload
      });
      if (!data || !data.length) return { error: "注册失败，请稍后重试" };
      const userData = data[0];
      setToken(userData.session_token || null);
      const u = await buildUserInfo(userData);
      setStoredUser(u);
      emitChange();
      return { ok: true, user: u };
    } catch (e) {
      return { error: friendlyAuthError(e.message) };
    }
  }

  async function logout() {
    try { await rpc("logout", {}); } catch {}
    setToken(null); setStoredUser(null);
    emitChange();
  }

  async function reconcile() {
    const tok = getToken();
    if (!tok) {
      if (localStorage.getItem(USER_KEY)) { setStoredUser(null); emitChange(); }
      return null;
    }
    try {
      const data = await rpc("auth_identity", {});
      if (data && data.ok) {
        const stored = getStoredUser() || {};
        const next = {
          username: data.username,
          user_no: data.user_no ?? null,
          hash_id: data.hash_id || stored.hash_id || "",
          bio: data.bio ?? stored.bio ?? "",
          is_admin: !!data.is_admin,
          username_changed_at: data.username_changed_at || null
        };
        setStoredUser(next);
        emitChange();
        return next;
      }
      if (data && data.reason === "no_session") {
        setToken(null); setStoredUser(null); emitChange(); return null;
      }
      return getUser();
    } catch { return getUser(); }
  }

  // ── 弹窗与徽标 UI ──
  function injectStyle() {
    if (document.getElementById("stg-auth-style")) return;
    const st = document.createElement("style");
    st.id = "stg-auth-style";
    st.textContent = `
      .stg-auth-ov { position: fixed; inset: 0; background: rgba(32,26,20,.48); backdrop-filter: blur(3px); z-index: 99999; display: flex; align-items: center; justify-content: center; padding: 18px; font-family: "PingFang SC","Microsoft YaHei",sans-serif; }
      .stg-auth-box { width: min(390px, 100%); background: #faf7f0; color: #2a2520; border: 1px solid rgba(42,37,32,.16); border-radius: 14px; padding: 24px; position: relative; box-shadow: 0 24px 60px rgba(20,15,8,.3); }
      .stg-auth-box h3 { margin: 0 0 6px; font-family: "Noto Serif SC","Songti SC","STSong","SimSun",serif; font-size: 22px; letter-spacing: .06em; }
      .stg-auth-sub { font-size: 12.5px; color: #6f655a; margin-bottom: 16px; line-height: 1.5; }
      .stg-auth-close { position: absolute; right: 14px; top: 12px; border: none; background: none; font-size: 23px; color: #6f655a; cursor: pointer; line-height: 1; }
      .stg-auth-seg { display: flex; border: 1px solid rgba(42,37,32,.16); border-radius: 8px; overflow: hidden; margin-bottom: 14px; }
      .stg-auth-seg button { flex: 1; padding: 9px 0; border: none; background: transparent; color: #6f655a; font-size: 14px; font-weight: 600; cursor: pointer; }
      .stg-auth-seg button.on { background: #2a2520; color: #fff8ef; }
      .stg-auth-in { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid rgba(42,37,32,.2); border-radius: 8px; background: #fff; font-size: 14px; margin-bottom: 10px; color: #2a2520; outline: none; }
      .stg-auth-in:focus { border-color: #b5382b; }
      .stg-auth-err { color: #b5382b; font-size: 12.5px; margin: 2px 0 10px; min-height: 18px; line-height: 1.4; }
      .stg-auth-btn { width: 100%; padding: 11px; border-radius: 8px; border: 1px solid #b5382b; background: #b5382b; color: #fff8ef; font-size: 14px; font-weight: 700; cursor: pointer; }
      .stg-auth-btn:disabled { opacity: .5; cursor: not-allowed; }
      .stg-auth-foot { margin-top: 12px; text-align: center; font-size: 12.5px; color: #6f655a; }
      .stg-auth-foot button { border: none; background: none; color: #b5382b; font-weight: 600; cursor: pointer; font-size: 12.5px; }
      .stg-acct-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px 4px 4px; border-radius: 999px; border: 1px solid rgba(42,37,32,.16); background: #faf7f0; color: #2a2520; font-size: 12.5px; font-weight: 600; cursor: pointer; max-width: 190px; }
      .stg-acct-pill .av { width: 22px; height: 22px; border-radius: 50%; background: #b5382b; color: #fff8ef; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; font-family: "Songti SC",serif; }
      .stg-acct-pill .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 110px; }
      .stg-guest-btn { border: 1px solid rgba(181,56,43,.4); background: rgba(181,56,43,.07); color: #b5382b; border-radius: 999px; padding: 5px 12px; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; }
    `;
    document.head.appendChild(st);
  }

  function createCaptcha() {
    const b = new Uint8Array(2); crypto.getRandomValues(b);
    return { a: b[0] % 10, b: b[1] % 10, answer: (b[0] % 10) + (b[1] % 10) };
  }

  function openAuthModal(opts) {
    injectStyle();
    opts = opts || {};
    let mode = opts.mode === "register" ? "register" : "login";
    let cap = createCaptcha(), busy = false;
    const ov = document.createElement("div");
    ov.className = "stg-auth-ov";
    function render(err) {
      ov.innerHTML = `
        <div class="stg-auth-box">
          <button class="stg-auth-close" type="button">×</button>
          <h3>${mode === "login" ? "登录主站账号" : "注册主站账号"}</h3>
          <div class="stg-auth-sub">与 STGBLOG 主站账号互通 · 登录后各游戏统一使用你的账号名</div>
          <div class="stg-auth-seg">
            <button type="button" data-m="login" class="${mode === "login" ? "on" : ""}">登录</button>
            <button type="button" data-m="register" class="${mode === "register" ? "on" : ""}">注册</button>
          </div>
          <form id="stgAuthForm">
            <input class="stg-auth-in" name="u" type="text" placeholder="用户名" autocomplete="username" maxlength="20" value="">
            <input class="stg-auth-in" name="p" type="password" placeholder="密码（至少 6 位）" autocomplete="${mode === "login" ? "current-password" : "new-password"}">
            ${mode === "register" ? `
              <input class="stg-auth-in" name="p2" type="password" placeholder="确认密码" autocomplete="new-password">
              <input class="stg-auth-in" name="cap" type="text" inputmode="numeric" placeholder="验证码：${cap.a} + ${cap.b} = ?">
            ` : ""}
            <div class="stg-auth-err">${err ? String(err).replace(/[<>&]/g, c => ({"<":"&lt;",">":"&gt;","&":"&amp;"}[c])) : ""}</div>
            <button class="stg-auth-btn" type="submit" ${busy ? "disabled" : ""}>${busy ? "处理中…" : (mode === "login" ? "登录" : "注册并登录")}</button>
          </form>
          <div class="stg-auth-foot">${mode === "login" ? "没有主站账号？" : "已有账号？"}<button type="button" id="stgAuthSwitch">${mode === "login" ? "立即注册" : "直接登录"}</button></div>
        </div>`;
      ov.querySelector(".stg-auth-close").onclick = () => close();
      ov.querySelectorAll("[data-m]").forEach(b => b.onclick = () => { mode = b.dataset.m; cap = createCaptcha(); render(); });
      ov.querySelector("#stgAuthSwitch").onclick = () => { mode = mode === "login" ? "register" : "login"; cap = createCaptcha(); render(); };
      ov.querySelector("#stgAuthForm").onsubmit = async e => {
        e.preventDefault();
        if (busy) return;
        const fd = new FormData(e.target);
        const u = String(fd.get("u") || "").trim(), p = String(fd.get("p") || "");
        if (mode === "register") {
          const p2 = String(fd.get("p2") || ""), capV = String(fd.get("cap") || "");
          if (!/^[\u4e00-\u9fa5A-Za-z0-9_]{3,20}$/.test(u)) return render("用户名 3-20 位（中英文、数字或下划线）");
          if (p.length < 6) return render("密码至少 6 位");
          if (p !== p2) return render("两次输入的密码不一致");
          if (Number(capV) !== cap.answer) { cap = createCaptcha(); return render("验证码算错啦，请重试"); }
        } else if (!u || !p) return render("请输入用户名和密码");
        busy = true; render();
        // 渲染 loading 后恢复已输入用户名
        const uIn = ov.querySelector('[name="u"]'); if (uIn) uIn.value = u;
        const res = mode === "login" ? await login(u, p) : await register(u, p);
        busy = false;
        if (res.error) { cap = createCaptcha(); render(res.error); return; }
        close();
        if (typeof opts.onSuccess === "function") { try { opts.onSuccess(res.user); } catch (err) { console.warn(err); } }
      };
    }
    function onKey(e) { if (e.key === "Escape") close(); }
    function close() { ov.remove(); document.removeEventListener("keydown", onKey); }
    document.addEventListener("keydown", onKey);
    render();
    document.body.appendChild(ov);
    setTimeout(() => { const i = ov.querySelector('[name="u"]'); if (i) i.focus(); }, 50);
    return { close };
  }

  function openAccountModal(opts) {
    injectStyle();
    opts = opts || {};
    const u = getUser();
    if (!u) { openAuthModal(opts); return; }
    const ov = document.createElement("div");
    ov.className = "stg-auth-ov";
    ov.innerHTML = `
      <div class="stg-auth-box">
        <button class="stg-auth-close" type="button">×</button>
        <h3>${String(u.username).replace(/[<>&]/g, "")}</h3>
        <div class="stg-auth-sub">主站账号已连接 · 游戏内名字与主站自动保持一致</div>
        <div style="font-size:12.5px;color:#6f655a;background:rgba(42,37,32,.05);border-radius:8px;padding:10px 12px;margin-bottom:16px">
          ${u.hash_id ? "标识：" + String(u.hash_id).replace(/[<>&]/g, "") : "已同步登录状态"}
        </div>
        <div style="display:flex;gap:8px">
          <button class="stg-auth-btn" id="stgGoMain" type="button" style="flex:1;background:#2a2520;border-color:#2a2520">前往主站 ↗</button>
          <button class="stg-auth-btn" id="stgDoOut" type="button" style="flex:1;background:#fff;color:#b5382b;border-color:rgba(181,56,43,.4)">退出登录</button>
        </div>
      </div>`;
    ov.querySelector(".stg-auth-close").onclick = () => ov.remove();
    ov.onclick = e => { if (e.target === ov) ov.remove(); };
    ov.querySelector("#stgGoMain").onclick = () => { window.open("/stgblog/", "_blank", "noopener"); };
    ov.querySelector("#stgDoOut").onclick = async () => {
      ov.remove();
      await logout();
      if (typeof opts.onLogout === "function") { try { opts.onLogout(); } catch (e) { console.warn(e); } }
    };
    document.body.appendChild(ov);
  }

  function mountBadge(el, opts) {
    if (!el) return;
    injectStyle();
    opts = opts || {};
    const draw = () => {
      const u = getUser();
      if (u) {
        el.innerHTML = `<button type="button" class="stg-acct-pill" title="查看账号 / 退出登录"><span class="av">${escHtml(u.username.slice(0, 1))}</span><span class="nm">${escHtml(u.username)}</span></button>`;
        el.querySelector("button").onclick = () => openAccountModal(opts);
      } else {
        el.innerHTML = `<button type="button" class="stg-guest-btn">登录 / 注册</button>`;
        el.querySelector("button").onclick = () => openAuthModal(opts);
      }
    };
    draw();
    onChange(draw);
    return draw;
  }
  function escHtml(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

  global.StgAuth = {
    getUser, getToken, login, register, logout, reconcile, onChange,
    openAuthModal, openAccountModal, mountBadge,
    userName: fallback => (getUser() ? getUser().username : (fallback || "游客"))
  };
})(window);
