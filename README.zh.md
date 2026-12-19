# dsh-docs-live 实时文档

**不用切浏览器，在 agent 里查最新库文档——只走白名单域名，有缓存、有上限、有超时。**

实时文档是本套件里唯一联网的插件，而且规矩很严：只访问白名单域名、只允许 `https`、拒绝重定向、5 秒超时、单响应 2MB 上限、本地缓存 24 小时。

- **零配置、零 API Key。** 只用公开源（npm、PyPI、crates.io）和官方文档站。
- **输入安全。** `library` 必须是纯包名，`evil.com/../../etc/passwd` 这种在拼 URL 之前就被拒绝。
- **离线可用。** 重复查询命中 `.dsh/docs-live-cache/`；真的断网时给出明确报错，不会崩。

## 安装

```bash
dsh plugin --profile web add dsh-docs-live
```

## 白名单域名

`registry.npmjs.org` · `pypi.org` · `raw.githubusercontent.com` · `developer.mozilla.org` · `react.dev` · `nodejs.org` · `docs.python.org` · `go.dev` · `doc.rust-lang.org` · `pkg.go.dev` · `crates.io` · `api.github.com`

## 工具

| 工具 | 输入 | 输出 |
| --- | --- | --- |
| `docs_search` | `library`、`query`、`version?`、`max_sources?` | BM25 打分的前 3 段，带来源 URL |
| `docs_get` | `library`、`topic`、`version?` | 最匹配的一整段（最多 6000 字符）和来源 |
| `docs_version` | `project_path?` | 从 `package.json`、`requirements.txt`、`go.mod`、`Cargo.toml` 读依赖版本 |

别名：`node`、`react`、`python`、`go`、`rust`、`mdn`。其它名称按 npm 包处理，失败后依次回退 PyPI、crates.io。

## 命令

```
/docs react useEffect cleanup
/docs get demo-lib retry with backoff
/docs version
```

## 安全说明

- 仅 `https://` 且属于白名单域名；禁用重定向（`redirect: "error"`）。
- 库名校验 `^@?[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)?$`；含 `..`、空格、协议、额外斜杠的一律拒绝。
- `AbortSignal.timeout` 5 秒超时、2MB 响应上限、`.dsh/docs-live-cache/` 缓存 24 小时。
- 零依赖、无遥测、不带任何凭据。

如果它帮你少切了一次标签页，⭐ [github.com/liuhange789/dsh-docs-live](https://github.com/liuhange789/dsh-docs-live)

MIT © liuhange