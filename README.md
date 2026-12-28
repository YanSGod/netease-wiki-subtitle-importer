![网易云歌词助手 · 双语歌词与时间轴校对](./docs/harbor-cover.jpg)

<p align="center">
  <a href="https://greasyfork.org/zh-CN/scripts/613284"><strong>在油叉安装</strong></a>　 · 　
  <a href="https://github.com/YanSGod/netease-wiki-subtitle-importer/releases/download/v3.3.0/netease-wiki-subtitle-importer-extension-v3.3.0.zip"><strong>下载 Chrome / Edge 扩展</strong></a>　 · 　
  <a href="https://github.com/YanSGod/netease-wiki-subtitle-importer/releases/download/v3.3.0/demo.html">下载离线演示</a>　 · 　
  <a href="./GUIDE.md">使用指南</a>
</p>

**网易云歌词助手**让你直接在网易云音乐百科里导入双语歌词和字幕。拖进一份 LRC 或 SRT，原文和译文就会按时间分栏。哪句漏译了、哪处时间标签对不上，点「只看异常」就能定位。

*Import subtitles, edit bilingual lyrics and check timestamps in NetEase Cloud Music Wiki. Available as a Tampermonkey userscript or a browser extension.*

## 先试一次校对

下载上方的离线演示，用浏览器打开 `demo.html`，点「校对原译」。从第 4 行开始，试着补上缺失的译文。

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
