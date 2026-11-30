# Changelog

## 0.2.0 — 2026-11-30

首个公开版本。

### 新增
- 按组点亮：工具按插件前缀自动分组，常驻几组、其余藏在 `tool_search` 后面
- `tool_search` 四种用法：无参列组 / `query` 关键词 / `names` 精确名 / `group` 点名（`"*"` 全点亮）
- 守卫自动点亮：模型直接调一个藏着的工具，`tools/pre-execute` 拦下并顺手点亮整组
- 点亮记录持久化，粒度可选 `session` / `cwd` / `global`
- 设置面板：开关 + 下拉，无手填输入框
- 启动体检：显示名重复、组匹配 0 个、别名指向不存在、工具被多组命中
- 中文别名表：44 条口语说法映射到工具名

### 实现说明
- 分组判定与配置书写顺序无关：精确 `match` > 最长前缀 > `auto:` 兜底
- 未归类工具按名字第一段自动成组（`mystery_tool` → `auto:mystery`）
- 零运行时依赖，不 import `@deepseek-ai/dsh-tools`（profile 里解析不到）
