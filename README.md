# 网易云歌词助手 · 双语 SRT 导入与 LRC 校对

![网易云歌词助手 · 双语歌词与时间轴校对](./docs/harbor-cover.jpg)

<p align="center">
  <a href="https://greasyfork.org/zh-CN/scripts/613284"><strong>在油叉安装</strong></a>　 · 　
  <a href="https://github.com/YanSGod/netease-wiki-subtitle-importer/releases/download/v3.4.0/netease-wiki-subtitle-importer-extension-v3.4.0.zip"><strong>下载 Chrome / Edge 扩展</strong></a>　 · 　
  <a href="https://github.com/YanSGod/netease-wiki-subtitle-importer/releases/download/v3.4.0/demo.html">下载离线演示</a>　 · 　
  <a href="./GUIDE.md">使用指南</a>
</p>

把一份双语 SRT 拖进网易云音乐百科的歌词编辑页，按时间预览原文和译文。字幕里中文在上、外语在下？选「首行译文，其余原文」，整份字幕就能换过来。校对后可导出双语 LRC，也可以写入编辑器，自己提交审核。

*Import bilingual SRT subtitles into NetEase Cloud Music Wiki, check timestamps and export LRC lyrics. Available as a Tampermonkey userscript or a Chrome / Edge extension.*

## 试试双语 SRT 导入

1. 打开上方的离线演示，把 [harbor.srt](./examples/harbor.srt) 拖到工具栏。第一行应当是左边 `Harbor entrance`，右边 `港口入口`。
2. 点「取消」，改拖 [harbor-zh-first.srt](./examples/harbor-zh-first.srt)。这份示例把译文放在上面。用 3.4 版的「首行译文，其余原文」重新分栏，两份预览应当一致。
3. 确认写入后，点「导出 LRC」。这里只用虚构的港口指示牌，演示页不会提交任何内容。

[安装和示例下载](https://yansgod.github.io/netease-wiki-subtitle-importer/)　·　[3.4.0 油猴脚本](https://github.com/YanSGod/netease-wiki-subtitle-importer/releases/download/v3.4.0/netease-wiki-subtitle-importer.user.js)

## 先试一次校对

重新打开 `demo.html`，点「校对原译」，勾选「只看异常」。从第 4 行开始，试着补上缺失的译文。

![Harbor Walk 校对示例，第 4 行缺译，另外几行标出了标签精度和重复句译法的差异](./docs/compare-v32.png)

点时间可以回到原句。修改后点「重新预览」，确认写入后仍可撤销。也可以在「更多 → AI 助手」中试填内置译文。演示全程离线，无需账号或密钥。

## 在网易云音乐上使用

| 安装方式 | 操作 |
| --- | --- |
| 油猴脚本 | 安装 Tampermonkey 等脚本管理器后，在[油叉](https://greasyfork.org/zh-CN/scripts/613284)点「安装此脚本」，或[直接从 GitHub 安装](https://raw.githubusercontent.com/YanSGod/netease-wiki-subtitle-importer/main/netease-wiki-subtitle-importer.user.js)。 |
| Chrome / Edge 扩展 | 解压扩展 ZIP，在 `chrome://extensions/` 或 `edge://extensions/` 打开开发者模式，加载含 `manifest.json` 的目录。 |

两种方式选一种即可。刷新歌曲页，点击「编辑百科歌词」，把歌词或字幕拖进工具栏。插件保留网易云的只读限制，最后由你核对并手动提交审核。

## 还可以做什么

- **整理字幕**　导入 LRC、SRT、VTT、ASS、SSA、TTML、XML 或 TXT，校对后导出 LRC 或 SRT。
- **核对不同版本**　查找同曲和已有译文，选两份本地录音比对偏移和轻微变速。试听确认后再调整时间轴。
- **接着上次的进度**　按歌曲 ID 管理附件和草稿，记录投稿回执与审核状态，支持 JSON 备份。
- **按需翻译**　在「更多 → AI 助手」选出想翻译的行。可直接复制提示词或导出任务单，也可配置自己的接口翻译或转写。

普通导入、校对和本地录音比对无需 AI。使用 AI 时，所选原词、提示或音频会发往你配置的接口。草稿和队列保存在浏览器本地，请勿在备注中填写密钥。

[使用指南与构建方法](./GUIDE.md)　·　[示例文件](./examples/)　·　[版本记录](./CHANGELOG.md)　·　[反馈问题](https://github.com/YanSGod/netease-wiki-subtitle-importer/issues)　·　[MIT](./LICENSE)
