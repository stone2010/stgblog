# STGBLOG — 匿名加密校园社交论坛

> 面向熟人或校园圈子的匿名社交论坛：端到端加密私信、群聊、图片分享、荣誉成长体系与端侧 AI 聊天。
>
> **当前状态：运行中** · 功能完整可用，但用户较少 · Web 端部署于 GitHub Pages

## 一、项目背景

作者最初想做的是一个类似“自动表白墙”的校园论坛，希望借助匿名性提升自由度，从而规避学校老师对传统表白墙的审查。

但在实践中发现：

1. 想让普通同学在日常生活中自然、习惯性地访问一个网站，还是太困难了。
2. 项目初期用户很少，站内也没有什么有意思的内容，很难形成吸引力。
3. 曾尝试做成 WebView App，但效果也不好。

最终，项目虽然可以正常运行，但是缺少用户。

## 二、功能特性

### 内容与社交
- **匿名发帖**：文字 + 图片、话题分区、点赞 / 收藏 / 转发 / 引用、楼中楼评论
- **关注与粉丝**：个人主页、关注列表、粉丝列表
- **搜索**：全站内容检索
- **通知中心**：点赞、评论、回复、关注、转发、荣誉等类型提醒
- **管理后台**：管理员面板、认证审核、全站公告

### 私信与群聊
- **端到端加密私信**：基于 Web Crypto API（ECDH P-256 密钥交换 + AES-256-GCM 加密），密钥对在本地生成，私钥永不离开设备，服务端无法读取明文
- **群聊**：创建 / 加入 / 管理群组

### 成长与荣誉
- **荣誉体系**：成就徽章、荣誉卡片、荣誉中心
- **成长任务**：每日额度与活跃度成长

### AI 与体验
- **端侧中文 AI（Moon）**：推理运行在 Web Worker 中，带超时保护，UI 不卡顿，无需服务端
- **PWA**：Service Worker 离线缓存、可安装到桌面、自托管字体（大陆访问友好）
- **多主题**：默认 / Aurora / Editorial 等视觉风格
- **Android 客户端**：WebView 封装，GitHub Actions 自动构建 APK

## 三、技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | React 18 + Vite 5（JavaScript / JSX） |
| 后端 | Supabase（Postgres + Auth + RLS） |
| 加密 | Web Crypto API（ECDH P-256 + AES-256-GCM） |
| AI | 端侧模型 + Web Worker |
| 部署 | GitHub Actions → GitHub Pages（`gh-pages` 分支） |
| 客户端 | Android WebView（Gradle 构建） |

## 四、快速开始

```bash
git clone https://github.com/stone2010/stgblog.git
cd stgblog
npm install
cp .env.example .env   # 填入你的 Supabase URL 与 anon key
npm run dev
```

构建与预览：

```bash
npm run build
npm run preview
```

数据库结构见根目录 `migration*.sql` 与 `migrations/` 目录。

## 五、部署

- **Web**：推送到 `main` 分支后，`.github/workflows/deploy.yml` 自动构建并发布到 `gh-pages` 分支。
- **Android**：修改 `android-app/` 后推送，`.github/workflows/build-apk.yml` 自动构建 Debug / Release APK 并上传为 Artifact。
- 环境变量 `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY` 通过 GitHub Actions Variables / Secrets 注入。

## 六、安全设计

- 端到端加密私信：密钥对本地生成，私钥永不离开设备
- CSP 内容安全策略（见 `index.html`）
- Supabase RLS 行级权限控制
- 管理权限以服务端 `users.is_admin` 为准，不信任前端 localStorage
- 迁移脚本包含安全加固版本（v7 / v8）

## 七、作者感言

> 对于这种技术含量很低的项目，其实做出来项目不难，但是运营起来的逻辑很难跑起来。

## 八、核心结论

- **做出来不难**：技术实现不是主要障碍。
- **跑起来很难**：用户习惯、内容吸引力和运营逻辑才是关键。

## 九、可能发展方向

考虑把后端部署到轻量化硬件上，加入图片、语音功能，作为熟人圈子里的加密通话软件和社交网站。

## 十、协议

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) — 对所有人开放使用、修改与商用；Anthropic 及其关联方除外。
