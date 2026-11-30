# dsh-lazy-tools

On-demand tool loading for **DeepSeek Harness**. Keep a handful of hot tools resident, defer the rest behind a searchable index. The per-turn tool-definition payload drops from ~130K characters to ~15K.

按需加载工具。常驻一小撮高频工具，其余藏在 `tool_search` 后面，按需点亮。

---

## 问题

DSH 每轮请求都把全部工具定义塞进 system prompt。工具装多了之后这个数字会失控——我这边 137 个工具、130,565 字符，占整个 system prompt 的 85.6%，比历史对话还大。

后果不只是花钱：

- 前缀缓存一折之后，这些定义每轮仍然要占 37K token 当量
- 模型可选工具过多时准确率会下降（Anthropic 的说法是超过 30–50 个开始掉）
- 真正用得上的工具被淹没在列表里

而实际调用统计（最近 15 个会话、9,837 次真实工具调用）显示：**前 10 个工具占了 87%**，24 个小说工具总共被调 15 次，13 个 B 站工具一次没用。

## 效果

```
工具定义 130,565 字符  →  常驻 4 组约 15K 字符
每轮 token 当量 ~37K   →  ~4K
system prompt 占比 85.6%  →  ~12%
```

## 安装

克隆下来，把目录加进 profile 的 `dependencies` 和 `dsh.profile.bundles`：

```json
{
  "dependencies": {
    "dsh-lazy-tools": "file:/path/to/dsh-lazy-tools"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-lazy-tools"]
    }
  }
}
```

重启 DSH 生效。首次运行会自动写出 `~/.dsh/lazy-tools.json`。

要求 Node 20+（只用到标准库，没别的依赖）。

## 用法

模型侧：

```
tool_search()                      列出所有分组和点亮状态
tool_search(query: "账本")          关键词搜索，只点亮得分最高的那一组
tool_search(names: ["computer"])   按精确名点亮它所在的组
tool_search(group: "小说")          点名整组点亮（组 id 或中文名都行）
tool_search(group: "*")            逃生口：一次全点亮
```

**模型直接调一个没点亮的工具**时不用先搜：`tools/pre-execute` 会拦下它并顺手把整组点亮，返回一句话让模型下一轮直接调。

## 配置

`~/.dsh/lazy-tools.json`，改完重启生效。

```json
{
  "enabled": true,
  "enabledForSubagents": false,
  "persistActivation": true,
  "persistScope": "cwd",
  "residentGroups": ["core", "network", "context", "jobs"],
  "groups": {
    "novel-forge":  { "name": "小说", "prefix": ["novel_"] },
    "computer-use": { "name": "桌面", "prefix": ["computer"], "match": ["windows", "ui_elements"] }
  },
  "aliases": { "账本": "novel_ledger", "存文件": "write" }
}
```

| 字段 | 作用 |
|---|---|
| `enabled` | 总开关 |
| `enabledForSubagents` | 子代理要不要也启用（默认 false，子代理活短、藏了容易搜不到） |
| `persistActivation` | 点亮状态要不要写盘 |
| `persistScope` | 写盘粒度：`session` / `cwd`（默认）/ `global` |
| `residentGroups` | 常驻不藏的组 id |
| `groups` | 组定义，`match` 精确名、`prefix` 前缀 |
| `aliases` | 中文说法 → 工具名，搜索时自动展开 |

### 分组判定

```
精确 match（最优先） > 前缀最长者赢 > auto: 兜底
```

**跟配置文件里的书写顺序无关**。两个插件前缀互相包含时不会被短的那个抢走：

```json
"short":       { "prefix": ["novel"]  }
"novel-forge": { "prefix": ["novel_"] }
```

`novel_ledger` 归 `novel-forge`（6 字符 > 5 字符）。没被任何组匹配上的工具按名字第一段自动成组（`mystery_tool` → `auto:mystery`），显示成「自动:mystery」跟手配的区分开。

### 关于「按插件归属分组」

做不到，只能靠命名约定。DSH 的 `tools.view()` 返回的 `registrations` 只有 `{ definition, when }`，**不带任何来源字段**。可行的是约定「前缀 = 插件名」：遵守约定的零配置归对组，不遵守的落 `auto:` 兜底。两个不守约定的插件恰好共用前缀时会被并成一组——这个分不开。

### 启动体检

每个进程首次重算时跑一次，四类「写错了但看不出来」的问题直接 warn：

| 检查 | 报什么 |
|---|---|
| 显示名重复 | 两个组都叫「记忆」→ 点名只能命中先配的 |
| 组匹配 0 个 | `prefix` / `match` 写错，这组永远不会被点亮 |
| 别名指向不存在 | `"账本": "novel_ledgr"` 拼错 |
| 工具被多组命中 | 列出重叠的工具和实际归属 |

## 设置面板

设置 → **按需加载**。控件只有开关和下拉，没有要手打的输入框：启用插件、子代理启用、记住点亮状态、写盘粒度（下拉）、打开配置文件、每组点亮 / 取消。

面板只改持久层，不热改运行中的 agent —— 工具表一变就要重算前缀缓存，什么时候重启由用户定。

后端路由挂在 `/.dsh-lazy-tools/` 下：

| 路由 | 方法 | 作用 |
|---|---|---|
| `/state` | GET | 配置 + 每组实际抓到几个工具 + 点亮状态 |
| `/config` | POST | 白名单字段；`persistScope` 不在三档里就原样退回 |
| `/group` | POST | `{ id, activated }` 点亮或取消 |
| `/open-config` | POST | 打开配置文件 |

## 工作原理

- `agent/created` 时给每个 agent 挂三样：`tool_search` 工具、`tools/pre-execute` 守卫、一条 system prompt 摘要
- 算一次「哪些工具该藏」→ `agent.ctx.tools.restrict({ deny })` 藏起来
- 点亮时先撤旧 restrict 再重算（`view()` 返回的是受限后的集合，不撤会越裁越小）
- `syncing` 标志防 `tools/change` 递归
- agent scope 自己注册的工具不在 `restrictableNames` 里，`tool_search` 天生藏不掉
- 零依赖：不 `import @deepseek-ai/dsh-tools`（profile 里解析不到那个包），手写 definition 对象

### 为什么要写这个

npm 上的 `@studyzy/dsh-lazy-tools` 思路一样，但它锁死 `@deepseek-ai/dsh-system-prompt@0.2.0-rc.2`。0.2.2-rc.5 起 `system-prompt/assemble` 的 `assembly` 里不再带 `tools`（改成 waterfall 之后才合并），那个插件读到 `undefined` 就抛错，被自己的 try/catch 兜住、fail-open 成「所有工具照常全量下发」——面板看着装好了，只有日志刷 warn。

这个版本改用 `tools.restrict()`，那是公开 API，不依赖 assembly 的形状。

## 代价

点亮一次要重算工具表，那一轮前缀缓存重付一次。算过：`k < N × 0.1` 才省钱（N 轮会话、点亮 k 次）。所以**省钱不是主要价值**——主要价值是减少模型可选工具数和少读 37K token。

真正省钱的杠杆是历史对话，不是工具定义。

## License

MIT
