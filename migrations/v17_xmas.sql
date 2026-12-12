-- ============================================================
-- STGBLOG v17 · 隐藏圣诞树（云端留言 + 主站账号归属）
-- 幂等，可重复运行。
-- 设计：
--   · 一棵树归属一个主站账号（owner = username），建树必须用主站会话登录；
--   · 访客无需账号即可匿名留言（服务端校验长度 + 简单防灌水）；
--   · 楼主登录后可删除自己树上的留言；
--   · 所有写操作走 SECURITY DEFINER RPC，复用 v11 的 current_app_username() 会话解析；
--   · 读公开（表 RLS 允许 SELECT），任何人访问 ?u=账号 都能看到"这是谁的树"。
-- ============================================================

-- 1) 表 -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.xmas_trees (
  owner        TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  theme        TEXT NOT NULL DEFAULT 'winterStar',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.xmas_wishes (
  id          BIGSERIAL PRIMARY KEY,
  tree_owner  TEXT NOT NULL REFERENCES public.xmas_trees(owner) ON DELETE CASCADE,
  author      TEXT NOT NULL,
  content     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_xmas_wishes_owner ON public.xmas_wishes(tree_owner, created_at DESC);

-- 2) 权限 + RLS -----------------------------------------------
ALTER TABLE public.xmas_trees  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.xmas_wishes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS xmas_public_read_tree ON public.xmas_trees;
CREATE POLICY xmas_public_read_tree ON public.xmas_trees FOR SELECT USING (true);

DROP POLICY IF EXISTS xmas_public_read_wish ON public.xmas_wishes;
CREATE POLICY xmas_public_read_wish ON public.xmas_wishes FOR SELECT USING (true);

GRANT SELECT ON TABLE public.xmas_trees  TO anon, authenticated;
GRANT SELECT ON TABLE public.xmas_wishes TO anon, authenticated;

-- 3) 读：公开获取某棵树（含留言） -----------------------------
CREATE OR REPLACE FUNCTION public.xmas_get_tree(p_owner TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_owner TEXT; v_tree JSONB; v_wishes JSONB;
BEGIN
  v_owner := lower(btrim(COALESCE(p_owner, '')));
  IF length(v_owner) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_owner');
  END IF;
  SELECT jsonb_build_object(
    'owner', t.owner, 'display_name', t.display_name,
    'title', t.title, 'theme', t.theme, 'created_at', t.created_at
  ) INTO v_tree FROM public.xmas_trees t WHERE t.owner = v_owner;
  IF v_tree IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_tree');
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', w.id, 'author', w.author, 'content', w.content, 'created_at', w.created_at
  ) ORDER BY w.created_at DESC), '[]'::jsonb)
  INTO v_wishes FROM public.xmas_wishes w WHERE w.tree_owner = v_owner;
  RETURN jsonb_build_object('ok', true, 'tree', v_tree, 'wishes', v_wishes);
END;
$fn$;

-- 4) 建/改自己的树（必须登录；账号名不可改，显示名可改） -----
CREATE OR REPLACE FUNCTION public.xmas_save_tree(
  p_display_name TEXT, p_title TEXT DEFAULT '', p_theme TEXT DEFAULT 'winterStar'
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE
  v_owner TEXT; v_name TEXT; v_title TEXT; v_theme TEXT;
BEGIN
  v_owner := public.current_app_username();
  IF v_owner IS NULL THEN
    RAISE EXCEPTION '请先登录主站账号，才能拥有并认领一棵圣诞树';
  END IF;
  v_name  := btrim(COALESCE(p_display_name, ''));
  v_title := btrim(COALESCE(p_title, ''));
  v_theme := COALESCE(p_theme, 'winterStar');
  IF length(v_name) < 1 OR length(v_name) > 20 THEN
    RAISE EXCEPTION '显示名称需为 1–20 个字符';
  END IF;
  IF length(v_title) > 60 THEN
    RAISE EXCEPTION '一句话祝福不能超过 60 个字符';
  END IF;
  IF v_theme NOT IN ('winterStar','hearth','aurora','dawn') THEN
    v_theme := 'winterStar';
  END IF;
  INSERT INTO public.xmas_trees(owner, display_name, title, theme, created_at, updated_at)
  VALUES (v_owner, v_name, v_title, v_theme, now(), now())
  ON CONFLICT (owner) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    title        = EXCLUDED.title,
    theme        = EXCLUDED.theme,
    updated_at   = now();
  RETURN jsonb_build_object('ok', true, 'owner', v_owner, 'display_name', v_name);
END;
$fn$;

-- 5) 我是否已有树 / 我的树（登录态自检） ---------------------
CREATE OR REPLACE FUNCTION public.xmas_my_tree()
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_owner TEXT; v_has BOOLEAN; v_name TEXT;
BEGIN
  v_owner := public.current_app_username();
  IF v_owner IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_session');
  END IF;
  SELECT true, display_name INTO v_has, v_name FROM public.xmas_trees WHERE owner = v_owner;
  RETURN jsonb_build_object('ok', true, 'owner', v_owner,
    'has_tree', COALESCE(v_has, false), 'display_name', v_name);
END;
$fn$;

-- 6) 匿名留言（无需登录；校验 + 简单防灌水） -----------------
CREATE OR REPLACE FUNCTION public.xmas_add_wish(
  p_owner TEXT, p_author TEXT, p_content TEXT
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE
  v_owner TEXT; v_author TEXT; v_content TEXT; v_exists BOOLEAN; v_recent INT; v_id BIGINT;
BEGIN
  v_owner   := lower(btrim(COALESCE(p_owner, '')));
  v_author  := btrim(COALESCE(p_author, ''));
  v_content := btrim(COALESCE(p_content, ''));
  IF length(v_owner) = 0 THEN RAISE EXCEPTION '未指定圣诞树'; END IF;
  IF length(v_author) < 1 OR length(v_author) > 20 THEN RAISE EXCEPTION '署名需为 1–20 个字符'; END IF;
  IF length(v_content) < 1 OR length(v_content) > 200 THEN RAISE EXCEPTION '祝福内容需为 1–200 个字符'; END IF;
  SELECT true INTO v_exists FROM public.xmas_trees WHERE owner = v_owner;
  IF NOT COALESCE(v_exists, false) THEN RAISE EXCEPTION '这棵圣诞树还不存在'; END IF;
  -- 防灌水：同一署名 60 秒内最多 3 条
  SELECT count(*) INTO v_recent FROM public.xmas_wishes
   WHERE tree_owner = v_owner AND author = v_author AND created_at > now() - interval '60 seconds';
  IF v_recent >= 3 THEN RAISE EXCEPTION '留言太快了，稍等一会儿再来～'; END IF;
  INSERT INTO public.xmas_wishes(tree_owner, author, content, created_at)
  VALUES (v_owner, v_author, v_content, now()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$fn$;

-- 7) 楼主删除自己树上的留言（必须登录且是树主人） -----------
CREATE OR REPLACE FUNCTION public.xmas_delete_wish(p_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_owner TEXT; v_target TEXT;
BEGIN
  v_owner := public.current_app_username();
  IF v_owner IS NULL THEN RAISE EXCEPTION '请先登录主站账号'; END IF;
  SELECT tree_owner INTO v_target FROM public.xmas_wishes WHERE id = p_id;
  IF v_target IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF v_target <> v_owner THEN RAISE EXCEPTION '只能删除自己树上的留言'; END IF;
  DELETE FROM public.xmas_wishes WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$fn$;

-- 8) 授权 -----------------------------------------------------
GRANT EXECUTE ON FUNCTION public.xmas_get_tree(TEXT)            TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_save_tree(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_my_tree()                 TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_add_wish(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xmas_delete_wish(BIGINT)        TO anon, authenticated;

-- 9) 自检 -----------------------------------------------------
WITH c AS (
  SELECT
    (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='xmas_trees') AS t1,
    (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='xmas_wishes') AS t2,
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.proname='xmas_get_tree') AS f1,
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.proname='xmas_add_wish') AS f2,
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.proname='xmas_delete_wish') AS f3
)
SELECT CASE WHEN t1=1 AND t2=1 AND f1=1 AND f2=1 AND f3=1
            THEN '✅ v17 圣诞树云端留言已生效'
            ELSE '❌ 未完全生效，请重跑本文件' END AS verdict,
       t1, t2, f1, f2, f3 FROM c;
