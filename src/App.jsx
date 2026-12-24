import React, { useEffect, useRef, useState, useCallback } from "react";
import { supabase } from "./supabase";
import { hasLiked, hasViewed, saveLiked, saveViewed, toggleBookmark, isAdmin, showToast, bumpPostCounter, avatarColor } from "./utils";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { HonorsProvider, useHonors } from "./context/HonorsContext";
import { GrowthProvider, useGrowth } from "./context/GrowthContext";
import { quotaMessage } from "./growth";
import { useNotifications } from "./hooks/useNotifications";
import { useDM } from "./hooks/useDM";
import { useGroupChat } from "./hooks/useGroupChat";
import { Icons } from "./components/Icons";
import AuthModal from "./components/AuthModal";
import PostGateModal from "./components/PostGateModal";
import NotificationPage from "./components/NotificationPage";
import HomeFeed from "./components/HomeFeed";
import QuestionsPage from "./components/QuestionsPage";
import BlogPage from "./components/BlogPage";
import SectionNav from "./components/SectionNav";
import SearchPage from "./components/SearchPage";
import PostDetail from "./components/PostDetail";
import { EditorialTopStrip } from "./components/EditorialChrome";
import DmListPage from "./components/DmListPage";
import DmChatPage from "./components/DmChatPage";
import ProfilePage from "./components/ProfilePage";
import ProfileViewPage from "./components/ProfileViewPage";
import SettingsPage from "./components/SettingsPage";
import FollowersPage from "./components/FollowersPage";
import NewDmModal from "./components/NewDmModal";
import GroupListPage from "./components/GroupListPage";
import GroupChatPage from "./components/GroupChatPage";
import CreateGroupModal from "./components/CreateGroupModal";
import JoinGroupModal from "./components/JoinGroupModal";
import GroupSettingsModal from "./components/GroupSettingsModal";
import RepostModal from "./components/RepostModal";
import EditPostModal from "./components/EditPostModal";
import ErrorBoundary from "./components/ErrorBoundary";
import Onboarding from "./components/Onboarding";
import AnnouncementModal from "./components/AnnouncementModal";
import HonorsPage from "./components/HonorsPage";
import HonorToast from "./components/HonorToast";
import AdminPanel from "./components/AdminPanel";

// 荣誉体系开启后，发帖 / 点赞会派发此事件让成长数据做一次去抖刷新。
// 关闭时 HonorsProvider 不监听任何事件，因此这里派发是零成本的。
function notifyHonorsActivity() {
  try { window.dispatchEvent(new CustomEvent("stgblog:honors-activity")); } catch {}
}

// 通知下拉与通知页共用同一套文案（含 v12 的 honor 类型）
function notifMeta(type) {
  const m = {
    like: ["❤️", "赞了你的帖子"], comment: ["💬", "评论了你的帖子"],
    reply: ["↩️", "回复了你的评论"], follow: ["👤", "关注了你"],
    repost: ["🔁", "转发了你的帖子"], quote: ["💭", "引用了你的帖子"],
    honor: ["✦", "解锁了新成就，快去荣誉中心看看"],
  };
  return m[type] || ["🔔", "新通知"];
}

// 服务端 growth_quota_guard 抛出的额度类错误：交给发帖门禁弹窗做引导
function isQuotaError(msg) {
  return /每日最多|额度|未认证账号/.test(String(msg || ""));
}

function AppInner() {
  const { user, followingSet, keyPair, styleMode,
    reloginRequired, setReloginRequired } = useAuth();
  const honors = useHonors();
  const growth = useGrowth();
  // 侧栏入口只认服务端 users.is_admin，绝不读 localStorage 里的用户名
  const isServerAdmin = !!(growth.ready === true && growth.state?.is_admin);

  // Posts
  const [posts, setPosts] = useState([]);
  const [postsLoading, setPostsLoading] = useState(false);
  const [searchKey, setSearchKey] = useState("");
  const [composeText, setComposeText] = useState("");
  const [composeImages, setComposeImages] = useState([]);
  const [composeAnnouncement, setComposeAnnouncement] = useState(false);

  // Navigation
  const [page, setPage] = useState("home");
  const [mobileTab, setMobileTab] = useState("home");
  const [selectedPost, setSelectedPost] = useState(null);
  const [viewingProfile, setViewingProfile] = useState(null);
  const [followersPage, setFollowersPage] = useState(null); // { username, type }

  // Modals
  const [authOpen, setAuthOpen] = useState(false);
  // 隐藏页深链：?auth=register|login 直接打开对应表单，成功后回到 ?return= 指定的站内路径
  const [authInitialMode, setAuthInitialMode] = useState("login");
  const authReturnRef = useRef(null);
  // 发帖门禁：未认证引导 / 额度拦截（纯前端提示，权威判定仍在服务端）
  const [postGate, setPostGate] = useState(null); // null | { mode:"guide"|"quota" }
  const [honorsTab, setHonorsTab] = useState("badges");
  const guideSkippedRef = useRef(false);          // 本次会话内「跳过」后不再重复引导
  const pendingPostRef = useRef(null);            // 引导跳过后续执行的发帖动作

  // 会话失效（旧会话 / RLS 拒绝写操作）：显式引导重新登录，不再静默失败
  useEffect(() => {
    const onInvalid = () => {
      setReloginRequired?.(true);
      setAuthOpen(true);
      showToast("🔐 登录状态已过期，请重新登录后继续（密码不变）", 4200);
    };
    window.addEventListener("stgblog:session-invalid", onInvalid);
    return () => window.removeEventListener("stgblog:session-invalid", onInvalid);
  }, [setReloginRequired]);

  useEffect(() => {
    if (reloginRequired) setAuthOpen(true);
  }, [reloginRequired]);

  // 隐藏页（如圣诞树）引导注册/登录的深链入口
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const authParam = params.get("auth");
      const ret = params.get("return");
      // 只允许跳回本站 /stgblog/ 下的路径，避免开放重定向
      if (ret && /^\/stgblog\/[A-Za-z0-9_\-./?=&%]*$/.test(ret) && !ret.includes("..")) {
        authReturnRef.current = ret;
      }
      if (authParam === "register" || authParam === "login") {
        setAuthInitialMode(authParam);
        setAuthOpen(true);
        params.delete("auth");
        params.delete("return");
        const qs = params.toString();
        window.history.replaceState(window.history.state, "", window.location.pathname + (qs ? "?" + qs : "") + window.location.hash);
      }
    } catch {}
  }, []);

  const handleAuthSuccess = useCallback(() => {
    const ret = authReturnRef.current;
    authReturnRef.current = null;
    if (ret) window.location.assign(ret);
  }, []);

  const [newDmOpen, setNewDmOpen] = useState(false);
  const [repostModal, setRepostModal] = useState(null); // post to repost
  const [editPostModal, setEditPostModal] = useState(null); // post to edit
  const [onboardingShown, setOnboardingShown] = useState(() => {
    try { return localStorage.getItem("stgblog_onboarding_shown") === "true"; } catch { return false; }
  });

  // UI Theme（由 AuthContext 统一管理颜色模式/玻璃效果/字号；这里只保留旧版 Aurora 兼容）
  useEffect(() => {
    try { if (localStorage.getItem("stgblog_theme") === "aurora") document.documentElement.classList.add("theme-aurora"); } catch {}
  }, []);

  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [joinGroupOpen, setJoinGroupOpen] = useState(false);
  const [groupSettingsOpen, setGroupSettingsOpen] = useState(false);

  // 颜色模式统一在「设置 → 外观 → 颜色模式」调整；主界面不再重复放开关

  // PWA
  const [installPrompt, setInstallPrompt] = useState(null);
  const [canInstall, setCanInstall] = useState(false);
  const [publishing, setPublishing] = useState(false);

  // Refs
  const countedViewRef = useRef(new Set());
  const notifRef = useRef(null);
  const composeRef = useRef(null);
  const [notifOpen, setNotifOpen] = useState(false);

  // Hooks
  const { notifications, unreadCount, markAllRead, markOneRead } = useNotifications(user?.username);
  const { dmList, dmTarget, dmMessages, dmSending, dmUnreadCount, dmLive, dmLoadError, loadDmList, loadDmMessages, loadMoreDmMessages, sendDm, sendDmImage, viewDmImage, openDm, closeDm, markAsRead, recallDm, setDmTarget, togglePin, deleteConversation, setNickname } = useDM(user, keyPair);
  const { groups, activeGroup, groupMessages, groupMembers, groupSending, loadGroups, createGroup, joinGroup, shareGroupKey, leaveGroup, loadGroupMessages, loadMoreGroupMessages, sendGroupMessage, getGroupMembers, kickMember, deleteGroup, openGroup, closeGroup, updateGroupName, setMemberRole, transferOwnership } = useGroupChat(user, keyPair);

  // ─── Load posts ───
  // ─── 引用帖原帖补全：数据库只存 quote_of 外键，原帖内容需按 id 批量回查 ───
async function enrichQuotes(rows) {
  const qids = [...new Set((rows || []).map((p) => p.quote_of).filter(Boolean))];
  if (!qids.length) return rows;
  const { data: originals } = await supabase.from("posts").select("*").in("id", qids);
  if (!originals || !originals.length) return rows;
  const map = Object.fromEntries(originals.map((o) => [o.id, o]));
  return rows.map((p) => (p.quote_of && map[p.quote_of] ? { ...p, quote_data: map[p.quote_of] } : p));
}

const PAGE_SIZE = 30;
  const [hasMore, setHasMore] = useState(true);

  const loadPosts = useCallback(async () => {
    setPostsLoading(true);
    const { data, error } = await supabase.from("posts")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(PAGE_SIZE);
    if (!error && data) {
      const postIds = data.map((p) => p.id);
      if (postIds.length > 0) {
        const { data: commentCounts } = await supabase
          .from("comments")
          .select("post_id")
          .in("post_id", postIds);
        const countMap = {};
        if (commentCounts) {
          commentCounts.forEach((c) => { countMap[c.post_id] = (countMap[c.post_id] || 0) + 1; });
        }
        const enriched = await enrichQuotes(data.map((p) => ({ ...p, comment_count: countMap[p.id] || 0 })));
        setPosts(enriched);
      } else {
        setPosts([]);
      }
      setHasMore(data.length >= PAGE_SIZE);
    }
    setPostsLoading(false);
  }, []);

  const loadMorePosts = useCallback(async () => {
    if (!posts.length || !hasMore) return;
    const last = posts[posts.length - 1];
    const { data, error } = await supabase.from("posts")
      .select("*")
      .order("created_at", { ascending: false })
      .lt("created_at", last.created_at)
      .limit(PAGE_SIZE);
    if (!error && data && data.length > 0) {
      const postIds = data.map((p) => p.id);
      const { data: commentCounts } = await supabase
        .from("comments")
        .select("post_id")
        .in("post_id", postIds);
      const countMap = {};
      if (commentCounts) {
        commentCounts.forEach((c) => { countMap[c.post_id] = (countMap[c.post_id] || 0) + 1; });
      }
      const enriched = await enrichQuotes(data.map((p) => ({ ...p, comment_count: countMap[p.id] || 0 })));
      setPosts((prev) => [...prev, ...enriched]);
      setHasMore(data.length >= PAGE_SIZE);
    } else {
      setHasMore(false);
    }
  }, [posts, hasMore]);
  useEffect(() => { loadPosts(); }, [loadPosts]);

  // ─── PWA install ───
  useEffect(() => {
    const h = (e) => { e.preventDefault(); setInstallPrompt(e); setCanInstall(true); };
    window.addEventListener("beforeinstallprompt", h);
    if (/Chrome|Edg|SamsungBrowser/.test(navigator.userAgent) && !window.matchMedia('(display-mode: standalone)').matches) setCanInstall(true);
    return () => window.removeEventListener("beforeinstallprompt", h);
  }, []);

  // Close notif dropdown on outside click
  useEffect(() => {
    const h = (e) => { if (notifRef.current && !notifRef.current.contains(e.target)) setNotifOpen(false); };
    if (notifOpen) document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [notifOpen]);

  // ─── View counting (debounced, only for first page of posts) ───
  const viewCountTimerRef = useRef(null);
  const countViewsForPosts = useCallback((postList) => {
    if (!postList || postList.length === 0) return;
    const batch = [];
    postList.slice(0, 8).forEach((post) => {
      if (countedViewRef.current.has(post.id)) return;
      if (hasViewed(post.id)) { countedViewRef.current.add(post.id); return; }
      countedViewRef.current.add(post.id);
      saveViewed(post.id);
      batch.push({ id: post.id, views: (post.views || 0) + 1 });
    });
    if (batch.length === 0) return;
    setPosts((prev) => {
      const updated = [...prev];
      batch.forEach(({ id, views }) => {
        const idx = updated.findIndex((p) => p.id === id);
        if (idx >= 0) updated[idx] = { ...updated[idx], views };
      });
      return updated;
    });
    batch.forEach(({ id }) => {
      bumpPostCounter(id, "views", 1);
    });
  }, []);

  useEffect(() => {
    if (!posts.length) return;
    clearTimeout(viewCountTimerRef.current);
    viewCountTimerRef.current = setTimeout(() => {
      countViewsForPosts(posts);
    }, 2000);
    return () => clearTimeout(viewCountTimerRef.current);
  }, [posts, countViewsForPosts]);

  const navigate = useCallback((p) => {
    setPage(p);
    setSelectedPost(null);
    setViewingProfile(null);
    setFollowersPage(null);
    if (p === "dm" && user) {
      loadDmList();
      // 如果有未读消息，自动打开第一个未读对话
      const unread = dmList.find(m => !m.read && m.sender !== user.username);
      if (unread) setDmTarget(unread.sender);
      else if (dmList.length > 0) setDmTarget(dmList[0].username);
    }
    if (p === "groups" && user) loadGroups();
    closeGroup();
    setMobileTab(p === "home" ? "home" : p === "dm" ? "dm" : p === "groups" ? "groups" : (p === "profile" || p === "settings" || p === "honors" || p === "admin") ? "me" : p === "notifications" ? "notif" : "home");
    window.history.pushState({ page: p }, "", `#${p}`);
  }, [user, loadDmList, dmList, setDmTarget, loadGroups, closeGroup]);

  // 额度拦截：先拉取最新 growth 状态再弹窗，保证「已发 X/Y」数字准确
  const openQuotaGate = useCallback(async () => {
    let st = growth.state;
    try {
      const { data } = await supabase.rpc("growth_state");
      if (data?.ok) st = data;
    } catch {}
    growth.refresh?.();
    setPostGate({ mode: "quota", quota: st?.quota, pow_seconds: st?.pow_seconds, imageQuota: st?.image_quota });
  }, [growth]);

  // 发帖门禁：去真人认证 / 跳过引导 / 关闭额度提示
  const openVerifyFromGate = useCallback(() => {
    setPostGate(null);
    setHonorsTab("verify");
    navigate("honors");
  }, [navigate]);
  const skipGateAndContinue = useCallback(() => {
    guideSkippedRef.current = true;
    setPostGate(null);
    const pending = pendingPostRef.current;
    pendingPostRef.current = null;
    if (pending) pending();
  }, []);
  const closeGate = useCallback(() => setPostGate(null), []);

  // v14：改名成功后整页刷新，回到设置页而不是首页
  useEffect(() => {
    if (!user) return;
    try {
      if (sessionStorage.getItem("stgblog_after_rename") === "settings") {
        sessionStorage.removeItem("stgblog_after_rename");
        navigate("settings");
      }
    } catch {}
  }, [user, navigate]);

  useEffect(() => {
    const handlePopState = (e) => {
      if (e.state?.page) {
        setPage(e.state.page);
        setSelectedPost(null);
        setDmTarget(null);
        setViewingProfile(null);
        setFollowersPage(null);
        closeGroup();
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [closeGroup]);

  // Deep link (run once when posts load)
  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (deepLinkDone.current || !posts.length) return;
    const params = new URLSearchParams(window.location.search);
    const pid = params.get("post");
    if (pid) {
      const found = posts.find((p) => String(p.id) === String(pid));
      if (found) openPostDetail(found);
    }
    const pageParam = params.get("page");
    if (pageParam && user) {
      if (pageParam === "dm") navigate("dm");
      else if (pageParam === "groups") navigate("groups");
      window.history.replaceState({}, "", window.location.pathname);
    }
    deepLinkDone.current = true;
  }, [posts, user, navigate]);

  // ─── 详情页滚动位置记忆（U-5）───────────────────────────────────────
  // 旧实现用 effect 在 selectedPost 变化后记录 scrollY，但详情页挂载时的
  // scrollTo(0) 会先把 0 记成"进入前位置"。改为在点击处同步快照。
  const feedScrollRef = useRef(0);
  const openPostDetail = useCallback((post) => {
    if (!post) return;
    feedScrollRef.current = window.scrollY || window.pageYOffset || 0;
    setSelectedPost(post);
  }, []);
  useEffect(() => {
    if (selectedPost) return;
    const y = feedScrollRef.current;
    if (y <= 0) return;
    // 列表重新渲染完成后再还原，双 rAF + 一次兜底，避免内容未布局时被重置
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.scrollTo(0, y);
      setTimeout(() => {
        if (Math.abs((window.scrollY || 0) - y) > 2) window.scrollTo(0, y);
      }, 150);
    }));
  }, [selectedPost]);

  // ─── PWA Notification Permission ───
  useEffect(() => {
    if (!user) return;
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, [user]);

  // ─── PWA Badge + Native Notifications ───
  const prevTotalRef = useRef(0);
  useEffect(() => {
    if (!user) {
      try { navigator.clearAppBadge?.(); } catch {}
      prevTotalRef.current = 0;
      return;
    }
    const total = (dmUnreadCount || 0) + (unreadCount || 0);

    try {
      // headless 浏览器(自动化测试环境)的 BadgeService 未实现,调用会导致渲染进程被杀
      const isHeadless = /Headless/i.test(navigator.userAgent);
      if (!isHeadless) {
        if (total > 0) navigator.setAppBadge?.(total);
        else navigator.clearAppBadge?.();
      }
    } catch {}
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: "BADGE_UPDATE", count: total });
    } catch {}

    if (total > prevTotalRef.current && prevTotalRef.current > 0) {
      const newCount = total - prevTotalRef.current;
      if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
        const notifTitle = dmUnreadCount > 0 ? "新私信" : "新通知";
        const notifBody = dmUnreadCount > 0
          ? `你有 ${dmUnreadCount} 条未读私信`
          : `你有 ${unreadCount} 条新通知`;
        try {
          const n = new Notification(notifTitle, {
            body: notifBody,
            icon: "./icon-192.png",
            badge: "./icon-192.png",
            tag: "stgblog-unread",
            vibrate: [200, 100, 200],
          });
          n.onclick = () => {
            window.focus();
            if (dmUnreadCount > 0) navigate("dm");
            else navigate("notifications");
            n.close();
          };
        } catch {}
      }
    }
    prevTotalRef.current = total;
  }, [user, dmUnreadCount, unreadCount, navigate]);

  // ─── Handlers ───
  const handlePublish = useCallback(async (skipGate = false) => {
    if (!user) { setAuthOpen(true); return; }
    if (publishing) return;
    const content = composeText.trim();
    const imgs = Array.isArray(composeImages) ? composeImages : [];
    if (!content && imgs.length === 0) return;
    if (content.length > 5000) { alert("内容不能超过5000字"); return; }
    // 未认证引导：仅当成长体系已启用、明确未认证、非管理员、本次会话未跳过时拦截
    if (!skipGate && growth.ready === true && growth.state &&
        !growth.state.is_verified && !growth.state.is_admin && !guideSkippedRef.current) {
      pendingPostRef.current = () => handlePublish(true);
      setPostGate({ mode: "guide", quota: growth.state.quota, pow_seconds: growth.state.pow_seconds });
      return;
    }
    setPublishing(true);
    try {
      let post = null;
      const makeAnnouncement = isAdmin(user) && composeAnnouncement;
      if (makeAnnouncement) {
        // 公告走直接插入，带上 is_announcement 标记（create_post RPC 不含该字段）
        try {
          const { data, error } = await supabase.from("posts").insert([{
            title: content.slice(0, 60),
            content,
            author: user.username,
            category: "公告",
            likes: 0, views: 0, reposts: 0, pinned: false, edited: false,
            is_announcement: true, images: imgs,
          }]).select("*").single();
          if (error) throw error;
          post = data;
        } catch (annErr) {
          console.warn("公告插入失败（可能需要运行 migration_v10_announcement.sql），回退普通发帖:", annErr);
          const columnName = annErr?.message || "";
          if (/is_announcement/.test(columnName)) alert("公告标记失败：数据库缺少 is_announcement 字段。\n请在 Supabase SQL 编辑器运行仓库里的 migration_v10_announcement.sql 后重试。");
          // 回退为普通发帖（与普通路径一致）
          const { data, error } = await supabase.rpc("create_post", {
            p_username: user.username,
            p_content: content,
            p_category: "动态",
            p_images: imgs,
          });
          if (error) throw error;
          post = Array.isArray(data) ? data[0] : data;
        }
      } else {
        try {
          const { data, error } = await supabase.rpc("create_post", {
            p_username: user.username,
            p_content: content,
            p_category: "动态",
            p_images: imgs,
          });
          if (error) throw error;
          if (data) post = Array.isArray(data) ? data[0] : data;
        } catch (rpcErr) {
          // 额度/校验类错误必须原样抛出，不能被「RPC 不可用」回退逻辑吞掉后直写绕过。
          if (isQuotaError(rpcErr?.message) || /图片|内容长度|会话无效/.test(String(rpcErr?.message || ""))) throw rpcErr;
          // T2.5：安全 RPC 尚未上线时允许回退，但必须做等价校验，绝不"静默绕过校验"。
          if (!user?.username || (!content.trim() && imgs.length === 0) || content.length > 5000) {
            throw new Error("发帖校验未通过（内容为空、超长或未登录）");
          }
          console.warn("RPC create_post 不可用，已执行等价本地校验后直写:", rpcErr);
          const { data, error } = await supabase.from("posts").insert([{
            title: content.slice(0, 60),
            content,
            author: user.username,
            category: "动态",
            likes: 0, views: 0, reposts: 0, pinned: false, edited: false,
            images: imgs,
          }]).select("*").single();
          if (error) throw error;
          post = data;
        }
      }
      if (post) {
        setPosts((prev) => [post, ...prev]);
        setComposeText("");
        setComposeImages([]);
        setComposeAnnouncement(false);
        notifyHonorsActivity();
      }
    } catch (e) {
      console.error("发帖失败:", e);
      if (isQuotaError(e?.message)) {
        openQuotaGate();
      } else {
        alert(quotaMessage(e?.message || "网络错误"));
      }
    } finally {
      setPublishing(false);
    }
  }, [user, composeText, composeImages, publishing, composeAnnouncement, growth.ready, growth.state, openQuotaGate]);

  // ─── 提问站:发布问题 ───
  const handleAsk = useCallback(async (question) => {
    const q = String(question || "").trim();
    if (!q) return;
    if (!user) { setAuthOpen(true); return; }
    const { data, error } = await supabase.from("posts").insert([{
      title: q.slice(0, 100), content: q, author: user.username, category: "提问",
      likes: 0, views: 0, reposts: 0, pinned: false,
    }]).select("*").single();
    if (!error && data) {
      setPosts((prev) => [data, ...prev]);
      showToast("✅ 提问成功，等待大家回答");
      notifyHonorsActivity();
    } else if (isQuotaError(error?.message)) {
      openQuotaGate();
    } else {
      showToast(quotaMessage(error?.message || "未知错误"), 3600);
    }
  }, [user, openQuotaGate]);

  // ─── 长文站:发布长文(Markdown 或普通文本)───
  const handlePublishLongForm = useCallback(async ({ title, content, isMd }) => {
    if (!user) { setAuthOpen(true); return; }
    const t = String(title || "").trim(), c = String(content || "").trim();
    if (!t || !c) { showToast("标题和正文都不能为空", 3000); return; }
    const { data, error } = await supabase.from("posts").insert([{
      title: t.slice(0, 120), content: c, author: user.username, category: isMd ? "长文MD" : "长文",
      likes: 0, views: 0, reposts: 0, pinned: false,
    }]).select("*").single();
    if (!error && data) {
      setPosts((prev) => [data, ...prev]);
      showToast("✅ 长文已发布");
      notifyHonorsActivity();
    } else if (isQuotaError(error?.message)) {
      openQuotaGate();
    } else {
      showToast(quotaMessage(error?.message || "未知错误"), 3600);
    }
  }, [user, openQuotaGate]);

  // ─── 键盘快捷键（Ctrl+Enter 发布 · Ctrl+K 搜索 · Esc 关闭弹层）───
  // 注意：必须定义在 handlePublish 之后，否则依赖数组会在渲染期触发 TDZ 错误
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Ctrl+Enter 发送帖子
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        const textarea = composeRef.current;
        if (textarea && composeText.trim()) {
          textarea.focus();
          handlePublish();
        }
      }
      // Ctrl+K 打开搜索
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setPage("search");
      }
      // Esc 关闭模态框
      if (e.key === "Escape") {
        setAuthOpen(false);
        setNewDmOpen(false);
        setRepostModal(null);
        setEditPostModal(null);
        setCreateGroupOpen(false);
        setJoinGroupOpen(false);
        setGroupSettingsOpen(false);
        setPostGate(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [composeText, handlePublish]);

  const handleDeletePost = useCallback(async (post) => {
    if (!post || !user || post.author !== user.username) return;
    if (!window.confirm("确定删除？")) return;
    const { error } = await supabase.from("posts").delete().eq("id", post.id).eq("author", user.username);
    if (error) { showToast("删除失败：" + error.message, 3000); return; }
    setPosts((prev) => prev.filter((p) => p.id !== post.id));
    setSelectedPost(null);
  }, [user]);

  const handleEditPost = useCallback(async (postId, newContent) => {
    if (!user) return;
    const { error } = await supabase.from("posts").update({ content: newContent, title: newContent.slice(0, 60), edited: true }).eq("id", postId).eq("author", user.username);
    if (error) { showToast("编辑失败：" + error.message, 3000); return; }
    setPosts((prev) => prev.map((p) => p.id === postId ? { ...p, content: newContent, title: newContent.slice(0, 60), edited: true } : p));
    if (selectedPost?.id === postId) setSelectedPost((s) => s ? { ...s, content: newContent, title: newContent.slice(0, 60), edited: true } : s);
    setEditPostModal(null);
  }, [user, selectedPost]);

  const handleLike = useCallback(async (post) => {
    if (!post || hasLiked(post.id)) return;
    const next = (post.likes || 0) + 1;
    setPosts((prev) => prev.map((i) => i.id === post.id ? { ...i, likes: next } : i));
    if (selectedPost?.id === post.id) setSelectedPost((s) => s ? { ...s, likes: next } : s);
    saveLiked(post.id);
    const serverNext = await bumpPostCounter(post.id, "likes", 1);
    notifyHonorsActivity();
    if (serverNext != null && serverNext !== next) {
      setPosts((prev) => prev.map((i) => i.id === post.id ? { ...i, likes: serverNext } : i));
      if (selectedPost?.id === post.id) setSelectedPost((s) => s ? { ...s, likes: serverNext } : s);
    }
    if (user && post.author !== user.username) {
      await supabase.from("notifications").insert([{
        user_to: post.author, user_from: user.username, type: "like", post_id: post.id,
      }]);
    }
  }, [user, selectedPost]);

  const handleRepost = useCallback(async (post) => {
    if (!user) { setAuthOpen(true); return; }
    setRepostModal(post);
  }, [user]);

  const doRepost = useCallback(async (post) => {
    if (!user) return;
    const existing = posts.find((p) => p.author === user.username && p.repost_of === post.id);
    if (existing) return;
    const { data, error } = await supabase.from("posts").insert([{
      title: `转发: ${post.content?.slice(0, 40)}`, content: post.content,
      author: user.username, category: "动态",
      likes: 0, views: 0, reposts: 0, pinned: false,
      repost_of: post.id,
    }]).select("*").single();
    if (!error) {
      data.repost_data = post;
      setPosts((prev) => [data, ...prev]);
      bumpPostCounter(post.id, "reposts", 1);
      const next = (post.reposts || 0) + 1;
      setPosts((prev) => prev.map((p) => p.id === post.id ? { ...p, reposts: next } : p));
      if (user.username !== post.author) {
        await supabase.from("notifications").insert([{ user_to: post.author, user_from: user.username, type: "repost", post_id: post.id }]);
      }
      notifyHonorsActivity();
    } else {
      showToast(quotaMessage(error?.message || "转发失败"), 3600);
    }
  }, [user, posts]);

  const doQuote = useCallback(async (post, quoteText) => {
    if (!user) return;
    const { data, error } = await supabase.from("posts").insert([{
      title: quoteText.slice(0, 60), content: quoteText,
      author: user.username, category: "动态",
      likes: 0, views: 0, reposts: 0, pinned: false,
      quote_of: post.id,
    }]).select("*").single();
    if (!error) {
      data.quote_data = post;
      setPosts((prev) => [data, ...prev]);
      if (user.username !== post.author) {
        await supabase.from("notifications").insert([{ user_to: post.author, user_from: user.username, type: "quote", post_id: post.id }]);
      }
      notifyHonorsActivity();
    } else {
      showToast(quotaMessage(error?.message || "引用失败"), 3600);
    }
  }, [user]);

  const handleBookmark = useCallback((post) => {
    if (!post) return;
    toggleBookmark(post.id);
    // PostCard 是 memo 组件：只替换数组引用不会让卡片重渲染，
    // hasBookmarked() 便不会重新读取，表现为「点了书签没反应」。
    // 这里同时替换被点书签的 post 对象引用，强制该卡片刷新。
    setPosts((prev) => prev.map((p) => (p.id === post.id ? { ...p } : p)));
  }, []);

  const handleShare = useCallback(async (post) => {
    if (!post) return;
    const url = new URL(window.location.href); url.searchParams.set("post", String(post.id));
    const link = url.toString();
    try {
      await navigator.clipboard.writeText(link);
      showToast("🔗 链接已复制");
    } catch {
      // 剪贴板 API 不可用时的降级方案
      try {
        const ta = document.createElement("textarea");
        ta.value = link;
        ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        showToast("🔗 链接已复制");
      } catch {
        showToast("复制失败，请手动复制链接");
      }
    }
  }, []);

  const handleNotifClick = useCallback(async (notif) => {
    setNotifOpen(false);
    if (!notif.read) markOneRead(notif.id);
    if (notif.post_id) {
      const found = posts.find((p) => p.id === notif.post_id);
      if (found) { openPostDetail(found); setPage("home"); return; }
    }
    if (notif.type === "honor") { setPage("honors"); return; }
    if (notif.type === "follow") {
      setViewingProfile(notif.user_from);
      setPage("profile-view");
    }
  }, [posts, markOneRead]);

  const openUserClick = useCallback((username) => {
    if (user && username === user.username) { navigate("profile"); return; }
    setViewingProfile(username);
    setPage("profile-view");
    setSelectedPost(null);
  }, [user]);

  const handleHashtag = useCallback((tag) => {
    setSearchKey(tag);
    setPage("search");
    setMobileTab("search");
  }, []);

  const handleInstall = useCallback(async () => {
    if (installPrompt) {
      installPrompt.prompt();
      const { outcome } = await installPrompt.userChoice;
      if (outcome === "accepted") { setInstallPrompt(null); setCanInstall(false); }
      return;
    }
    if (!window.matchMedia('(display-mode: standalone)').matches) alert("请使用浏览器菜单中的「添加到主屏幕」功能安装");
  }, [installPrompt]);

  const topTitle = () => {
    // 详情页顶部保持品牌名，页头"← 帖子"由详情卡片自身呈现，避免两级标题重复
    if (page === "dm-chat") return dmTarget;
    if (page === "group-chat" && activeGroup) return activeGroup.name;
    if (page === "search") return "搜索";
    if (page === "questions") return "提问";
    if (page === "blog") return "博客";
    if (page === "dm") return "私信";
    if (page === "groups") return "群组";
    if (page === "notifications") return "通知";
    if (page === "profile-view") return viewingProfile;
    if (page === "followers") return followersPage?.type === "followers" ? "粉丝" : "关注";
    if (page === "settings") return "设置";
    if (page === "profile") return "个人";
    if (page === "honors") return "STG 荣誉体系";
    if (page === "admin") return "管理员模式";
    return "STGBLOG";
  };

  // ─── Page Router ───
  const renderPage = () => {
    if (followersPage) return <FollowersPage username={followersPage.username} type={followersPage.type} onBack={() => { setFollowersPage(null); setPage("home"); }} onUserClick={openUserClick} />;
    if (selectedPost) return (
      <PostDetail post={selectedPost} onClose={() => setSelectedPost(null)}
        onLike={handleLike} onShare={handleShare} onRepost={handleRepost} onBookmark={handleBookmark}
        onUserClick={openUserClick} onDeletePost={handleDeletePost} onEditPost={setEditPostModal}
        onHashtag={handleHashtag} />
    );
    if (page === "dm-chat" && dmTarget) return (
      <DmChatPage dmTarget={dmTarget} dmMessages={dmMessages} dmSending={dmSending}
        onSend={sendDm} onSendImage={sendDmImage} onImageViewed={viewDmImage} onBack={() => { closeDm(); setPage("dm"); }} onUserClick={openUserClick} onMarkAsRead={markAsRead}
        onLoadMore={loadMoreDmMessages} dmLive={dmLive} onRecall={recallDm}
        dmLoadError={dmLoadError} onReloadDm={() => loadDmMessages(dmTarget)} />
    );
    if (page === "notifications") return <NotificationPage notifications={notifications} onNotifClick={handleNotifClick} onBack={() => navigate("home")} />;
    if (page === "search") return <SearchPage searchKey={searchKey} setSearchKey={setSearchKey} posts={posts} onSelectPost={openPostDetail} onLike={handleLike} onShare={handleShare} onRepost={handleRepost} onBookmark={handleBookmark} onBack={() => navigate("home")} />;
    if (page === "dm") return <DmListPage dmList={dmList} onOpenDm={(u) => { openDm(u); setPage("dm-chat"); }} onNewDm={() => setNewDmOpen(true)} onTogglePin={togglePin} onDeleteConversation={deleteConversation} onSetNickname={setNickname} onOpenGroups={() => { setPage("groups"); setMobileTab("groups"); }} />;
    if (page === "groups") return <GroupListPage groups={groups} onOpenGroup={(g) => { openGroup(g); setPage("group-chat"); }} onCreateGroup={() => setCreateGroupOpen(true)} onJoinGroup={() => setJoinGroupOpen(true)} />;
    if (page === "group-chat" && activeGroup) return (
      <GroupChatPage group={activeGroup} messages={groupMessages} members={groupMembers} sending={groupSending}
        onSend={sendGroupMessage} onBack={() => { closeGroup(); setPage("groups"); }}
        onUserClick={openUserClick} onKickMember={kickMember} onDeleteGroup={(id) => { deleteGroup(id); setPage("groups"); }}
        onLeaveGroup={(id) => { leaveGroup(id); setPage("groups"); }} onGetMembers={getGroupMembers}
        onOpenSettings={() => setGroupSettingsOpen(true)} onShareKey={shareGroupKey}
        onLoadMore={loadMoreGroupMessages} />
    );
    if (page === "profile-view" && viewingProfile) return <ProfileViewPage viewingProfile={viewingProfile} posts={posts} onBack={() => { setViewingProfile(null); setPage("home"); setMobileTab("home"); }} onSelectPost={openPostDetail} onLike={handleLike} onShare={handleShare} onRepost={handleRepost} onBookmark={handleBookmark} onOpenDm={(u) => { openDm(u); setPage("dm-chat"); }} />;
    if (page === "admin") return <AdminPanel onBack={() => navigate(user ? "profile" : "home")} />;
    if (page === "honors") return <HonorsPage initialTab={honorsTab} onBack={() => navigate(user ? "profile" : "home")} />;
    if (page === "settings") return <SettingsPage onBack={() => { if (user) { navigate("profile"); } else { navigate("home"); } }} onOpenHonors={() => navigate("honors")} />;
    if (page === "profile") return <ProfilePage posts={posts} onAuthOpen={() => setAuthOpen(true)} onSelectPost={openPostDetail} onLike={handleLike} onShare={handleShare} onRepost={handleRepost} onBookmark={handleBookmark} onFollowersPage={(type) => setFollowersPage({ username: user?.username, type })} onOpenUser={openUserClick} onOpenSettings={() => navigate("settings")} onOpenHonors={() => navigate("honors")} />;
    if (page === "questions") return <QuestionsPage posts={posts} postsLoading={postsLoading} onAsk={handleAsk} onSelectPost={openPostDetail} onAuthOpen={() => setAuthOpen(true)} onUserClick={openUserClick} />;
    if (page === "blog") return <BlogPage posts={posts} postsLoading={postsLoading} publishing={publishing} onPublishLongForm={handlePublishLongForm} onSelectPost={openPostDetail} onAuthOpen={() => setAuthOpen(true)} onUserClick={openUserClick} />;
    return <HomeFeed posts={posts} postsLoading={postsLoading} hasMore={hasMore} loadMorePosts={loadMorePosts} searchKey={searchKey} composeText={composeText} setComposeText={setComposeText} onPublish={handlePublish} publishing={publishing} composeRef={composeRef} isAnnouncement={composeAnnouncement} onAnnouncementChange={setComposeAnnouncement} composeImages={composeImages} setComposeImages={setComposeImages} onSelectPost={openPostDetail} onLike={handleLike} onShare={handleShare} onRepost={handleRepost} onBookmark={handleBookmark} onHashtag={handleHashtag} onAuthOpen={() => setAuthOpen(true)} />;
  };

  return (
    <div className="app">
      {styleMode === "editorial" && <EditorialTopStrip />}
      <nav className="topnav">
        <div className="topnav-inner">
          <div className="topnav-brand" onClick={() => navigate("home")} style={{ cursor: "pointer" }}>
            <div className="topnav-logo">S</div>
            <span className="topnav-title">{topTitle()}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button className="compose-tool" onClick={() => navigate("settings")} title="设置"><Icons.Settings /></button>
            {canInstall && (
              <button className="compose-tool install-btn-nav" onClick={handleInstall} title="安装到桌面"><Icons.Install /></button>
            )}
            {user && (
              <div className="notif-wrap" ref={notifRef}>
                <button className="compose-tool" onClick={() => { setNotifOpen(!notifOpen); if (!notifOpen && unreadCount > 0) markAllRead(); }} title="通知" style={{ position: "relative" }}>
                  <Icons.Bell />
                  {unreadCount > 0 && <span className="notif-badge">{unreadCount > 9 ? "9+" : unreadCount}</span>}
                </button>
                {notifOpen && (
                  <div className="notif-dropdown">
                    <div className="notif-header">通知</div>
                    {notifications.length === 0 ? (
                      <div className="notif-empty">暂无通知</div>
                    ) : notifications.slice(0, 20).map((n) => (
                      <div key={n.id} className={`notif-item ${n.read ? "" : "unread"}`} onClick={() => handleNotifClick(n)}>
                        <div className="notif-icon">{notifMeta(n.type)[0]}</div>
                        <div className="notif-body">
                          <span className="notif-from">{n.user_from === "SYSTEM" ? "STG 荣誉体系" : n.user_from}</span>
                          <span className="notif-text">{notifMeta(n.type)[1]}</span>
                          <span className="notif-time">{/* formatTime */}</span>
                        </div>
                        {!n.read && <div className="notif-dot" />}
                      </div>
                    ))}
                    <button className="notif-view-all" onClick={() => { setNotifOpen(false); navigate("notifications"); }}>查看全部通知</button>
                  </div>
                )}
              </div>
            )}
            {user ? (
              <button className="compose-tool" onClick={() => navigate("profile")} title="个人">
                <div className="post-avatar" style={{ width: 28, height: 28, fontSize: 12, background: avatarColor(user.username) }}>{user.username[0]}</div>
              </button>
            ) : (
              <button className="topnav-login" onClick={() => setAuthOpen(true)}>登录</button>
            )}
          </div>
        </div>
      </nav>

      <SectionNav page={page} onNavigate={navigate} />

      {reloginRequired && !user && (
        <div className="relogin-banner" role="status">
          <span className="relogin-banner-icon">🔐</span>
          <div className="relogin-banner-text">
            <b>站点已完成安全升级</b>
            <span>旧的登录状态需要刷新一次，输入密码重新登录即可，账号与数据都不会丢失。</span>
          </div>
          <button className="relogin-banner-btn" onClick={() => setAuthOpen(true)}>重新登录</button>
        </div>
      )}

      <div className="desktop-wrap">
        <aside className="sidebar">
          {/* 一级内容入口（主页/提问/博客）统一交给顶部 SectionNav，侧栏只保留账号功能 */}
          <button className={`sidebar-btn ${page === "home" ? "on" : ""}`} onClick={() => navigate("home")}><span className="sb-icon"><Icons.Home /></span>主页</button>
          <button className={`sidebar-btn ${page === "search" ? "on" : ""}`} onClick={() => navigate("search")}><span className="sb-icon"><Icons.Search /></span>搜索</button>
          {user && <button className={`sidebar-btn ${page === "notifications" ? "on" : ""}`} onClick={() => navigate("notifications")}><span className="sb-icon"><Icons.Bell /></span>通知{unreadCount > 0 && <span className="sidebar-badge">{unreadCount > 9 ? "9+" : unreadCount}</span>}</button>}
          {user && <button className={`sidebar-btn ${page === "dm" || page === "dm-chat" ? "on" : ""}`} onClick={() => navigate("dm")}><span className="sb-icon"><Icons.Msg /></span>私信{dmUnreadCount > 0 && <span className="sidebar-badge">{dmUnreadCount > 9 ? "9+" : dmUnreadCount}</span>}</button>}
          {user && <button className={`sidebar-btn ${page === "groups" || page === "group-chat" ? "on" : ""}`} onClick={() => navigate("groups")}><span className="sb-icon"><Icons.Group /></span>群组</button>}
          {user && <button className={`sidebar-btn ${page === "profile" || page === "profile-view" || page === "followers" ? "on" : ""}`} onClick={() => navigate("profile")}><span className="sb-icon"><Icons.User /></span>个人</button>}
          {isServerAdmin && <button className={`sidebar-btn sidebar-btn-admin ${page === "admin" ? "on" : ""}`} onClick={() => navigate("admin")}><span className="sb-icon">🛡</span>管理员模式</button>}
          <button className={`sidebar-btn ${page === "settings" ? "on" : ""}`} onClick={() => navigate("settings")}><span className="sb-icon"><Icons.Settings /></span>设置</button>
          {user ? (
            <button className="sidebar-compose" onClick={() => { navigate("home"); setMobileTab("home"); setTimeout(() => composeRef.current?.focus(), 100); }}>发帖</button>
          ) : (
            <button className="sidebar-compose" onClick={() => setAuthOpen(true)}>登录</button>
          )}
        </aside>
        <div className="layout"><ErrorBoundary>{renderPage()}</ErrorBoundary></div>
      </div>

      {/* U-7：聊天/群聊页只保留 renderPage() 中 ErrorBoundary 内的那一份渲染。
          之前这里还有第二份 .dm-overlay，导致 .dm-input/.dm-chat-lock/.dm-chat-messages
          各出现 2 次、Realtime 重复订阅，且第二份不在 ErrorBoundary 内（私聊黑屏成因之一）。
          移动端全屏表现由 style.css 中 .layout > .dm-chat 的媒体查询承接。 */}

      {page !== "dm-chat" && page !== "group-chat" && (
        <nav className="bnav">
          <button className={`bnav-btn ${mobileTab === "home" ? "on" : ""}`} onClick={() => navigate("home")}><span className="bnav-icon"><Icons.Home /></span><span className="bnav-label">主页</span></button>
          <button className={`bnav-btn ${mobileTab === "search" ? "on" : ""}`} onClick={() => navigate("search")}><span className="bnav-icon"><Icons.Search /></span><span className="bnav-label">搜索</span></button>
          <button className={`bnav-btn ${mobileTab === "dm" ? "on" : ""}`} onClick={() => { if (user) navigate("dm"); else setAuthOpen(true); }} style={{ position: "relative" }}>
            <span className="bnav-icon"><Icons.Msg /></span><span className="bnav-label">私信</span>
            {dmUnreadCount > 0 && <span className="bnav-dot" />}
          </button>
          <button className={`bnav-btn ${mobileTab === "me" ? "on" : ""}`} onClick={() => navigate("profile")} style={{ position: "relative" }}>
            <span className="bnav-icon"><Icons.User /></span><span className="bnav-label">我的</span>
            {unreadCount > 0 && <span className="bnav-dot" />}
          </button>
          <button className="bnav-compose" onClick={() => { if (user) { navigate("home"); setMobileTab("home"); setTimeout(() => composeRef.current?.focus(), 100); } else setAuthOpen(true); }}>✎</button>
        </nav>
      )}

      {authOpen && <AuthModal initialMode={authInitialMode} onSuccess={handleAuthSuccess} onClose={() => setAuthOpen(false)} />}
      <PostGateModal
        mode={postGate?.mode}
        quota={{ ...(postGate?.quota || {}), pow_seconds: postGate?.pow_seconds }}
        imageQuota={postGate?.imageQuota}
        onVerify={openVerifyFromGate}
        onSkip={skipGateAndContinue}
        onClose={closeGate}
      />
      <AnnouncementModal user={user} />
      <HonorToast />
      {newDmOpen && <NewDmModal onClose={() => setNewDmOpen(false)} onStartDm={(target) => { setNewDmOpen(false); openDm(target); setPage("dm-chat"); }} />}
      {repostModal && <RepostModal post={repostModal} onRepost={doRepost} onQuote={doQuote} onClose={() => setRepostModal(null)} />}
      {editPostModal && <EditPostModal post={editPostModal} onSave={handleEditPost} onClose={() => setEditPostModal(null)} />}
      {createGroupOpen && <CreateGroupModal onClose={() => setCreateGroupOpen(false)} onCreateGroup={createGroup} />}
      {joinGroupOpen && <JoinGroupModal onClose={() => setJoinGroupOpen(false)} onJoinGroup={joinGroup} />}
      {groupSettingsOpen && activeGroup && (
        <GroupSettingsModal group={activeGroup} members={groupMembers}
          onClose={() => setGroupSettingsOpen(false)}
          onUpdateName={updateGroupName} onSetRole={setMemberRole}
          onKickMember={kickMember} onTransferOwnership={transferOwnership}
          onDeleteGroup={(id) => { deleteGroup(id); setGroupSettingsOpen(false); setPage("groups"); }}
          onLeaveGroup={(id) => { leaveGroup(id); setGroupSettingsOpen(false); setPage("groups"); }}
          onGetMembers={getGroupMembers} />
      )}
      {(!onboardingShown && !user) && (
        <Onboarding onComplete={() => setOnboardingShown(true)} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <HonorsProvider>
        <GrowthProvider>
          <AppInner />
        </GrowthProvider>
      </HonorsProvider>
    </AuthProvider>
  );
}
