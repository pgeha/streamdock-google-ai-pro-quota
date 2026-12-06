# Google AI Pro Quota — StreamDock 插件

在 Mirabox StreamDock（黑爵 / 魔派等 StreamDock 设备）上实时显示 **Antigravity / Google AI Pro** 的 **5 小时限额** 与 **周限额** 剩余百分比及重置倒计时，支持**点按立即刷新**与清晰高对比大字卡片 UI。

## 功能特性

- **双独立按键**：
  - **5小时限额**（`com.googleai.streamdock.proquota.fiveh`）：实时显示 `5H QUOTA`（或第三方组 `3P 5H`）剩余百分比、粗圆角进度条与重置倒计时。
  - **周限额**（`com.googleai.streamdock.proquota.weekly`）：实时显示 `WK QUOTA`（或第三方组 `3P WK`）剩余百分比、粗圆角进度条与重置倒计时。
- **点按立即刷新**：默认采用**仅手动点按刷新**（`自动刷新 = 0`，后台不启动任何子进程，绝不打断全屏游戏或视频）；点按任一按键立即同步最新余量并同时更新两个按键状态（成功闪烁对勾，异常闪烁警告与简短错误码）。如需后台定时轮询，可在属性面板将自动刷新间隔设为 `>= 15` 秒。
- **三种数据源模式**：
  1. **Antigravity CLI（`agy` · 默认推荐）**：调用官方只读命令 `agy -p "/usage" --output-format json`，**不消耗模型额度**，支持切换显示 **Gemini 模型组** 与 **Claude & GPT 模型组**。
  2. **Gemini 网页 Cookie（`gemini.google.com/usage`）**：支持直接粘贴浏览器 DevTools 复制的 `cURL` 或 `Cookie`，自动提取并查询网页端配额。
  3. **演示模式**：无需登录即可预览按键样式与点按刷新效果。
- **网络代理支持**：属性面板支持可选 HTTP 代理（如 `http://127.0.0.1:7890`）。

---

## 前置准备（使用 Antigravity CLI 实时模式）

如果您尚未安装官方 Antigravity CLI（`agy`），请先在终端安装并登录一次：

- **Windows（PowerShell）**：
  ```powershell
  irm https://antigravity.google/cli/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL https://antigravity.google/cli/install.sh | bash
  ```

安装完成后，在终端运行一次 `agy` 完成 Google 账号登录即可。

---

## 安装说明

### 方式一：双击安装包安装（推荐）

1. 前往 [GitHub Releases](https://github.com/pgeha/streamdock-google-ai-pro-quota/releases) 下载（或使用本地构建产物 `release/com.googleai.streamdock.proquota.sdPlugin`），分享或下载时请务必保持完整文件名 `com.googleai.streamdock.proquota.sdPlugin`，**不要**重命名为 `.zip` 或带有 `(1)` 后缀。
2. 确保 **StreamDock 软件** 已安装并在运行，直接**双击** `.sdPlugin` 文件，按软件提示确认安装。
3. 如软件未自动加载新插件，请完全退出并重启一次 StreamDock。

### 方式二：手动复制目录安装

如果无法双击安装，可将打包/解压后的 `com.googleai.streamdock.proquota.sdPlugin` 文件夹手动复制到 StreamDock 插件目录，然后**重启 StreamDock**：

- **Windows**：
  `%APPDATA%\HotSpot\StreamDock\plugins\com.googleai.streamdock.proquota.sdPlugin`
- **macOS**：
  `~/Library/Application Support/HotSpot/StreamDock/plugins/com.googleai.streamdock.proquota.sdPlugin`

---

## 使用说明

1. 在 StreamDock 软件右侧动作列表展开 **Google AI Pro** 分类。
2. 将 **「5小时限额」** 与 **「周限额」** 分别拖拽到设备按键上。
3. 选中按键打开属性面板：
   - 默认即使用 **Antigravity CLI（本机 `agy` 实时额度）**；如在终端非默认路径安装，可填写 `agy.exe` 路径。
   - 可在「当前按键显示模型组」中为按键单独选择 **Gemini 模型组** 或 **Claude & GPT 模型组**。
   - 如本机使用代理访问 Google，可填写 **HTTP 代理**（如 `http://127.0.0.1:7890`）并点击 **保存配置并立即刷新**。
4. 日常使用时，**点按设备上的任意一个按键**即可手动触发实时刷新。

---

## 常见错误码排查

| 按键显示 | 含义 | 解决方法 |
| --- | --- | --- |
| `NO AGY` | 未找到 `agy` 可执行文件 | 安装官方 `agy` CLI，或在属性面板填写 `agy.exe` 完整路径 |
| `AUTH ERR` | `agy` 未登录或网页 Cookie 已过期 | 在终端运行 `agy` 重新登录，或重新从 `gemini.google.com/usage` 复制 Cookie |
| `TIMEOUT` / `PROXY ERR` | 网络超时或代理连接失败 | 检查网络连接，并在属性面板填写正确的本机 HTTP 代理地址 |

---

## 本地开发与打包

```bash
cd plugin
npm install
npm run dev     # 开发模式部署到本机 StreamDock 插件目录
npm run build   # 使用 ncc 打包正式版并生成 release/com.googleai.streamdock.proquota.sdPlugin
```
