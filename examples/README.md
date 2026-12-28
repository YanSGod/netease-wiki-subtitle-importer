# 示例文件

这些文件只含演示用的港口指示牌，供离线试用。请勿提交示例数据。

把下面任一文件拖到 [3.4.0 离线演示](https://github.com/YanSGod/netease-wiki-subtitle-importer/releases/download/v3.4.0/demo.html) 的工具栏。三份文件应得到相同的七对文字，开头是 `Harbor entrance` 和 `港口入口`。可点「撤销歌词」返回最初状态。

| 文件 | 分栏方式 |
| --- | --- |
| [harbor.srt](./harbor.srt) | 上面英文，下面中文，默认自动识别 |
| [harbor-zh-first.srt](./harbor-zh-first.srt) | 上面中文，下面英文，点「首行译文，其余原文」 |
| [harbor.lrc](./harbor.lrc) | 原文和译文带相同时间标签，默认自动识别 |

template.wiki.json 可复制后填写。songId 是当前网易云歌曲的数字编号，建议用字符串保存。样例的 100 只用于演示，实际使用前请改成目标歌曲编号。缺少资料时保留空值。语种、艺人、词曲信息等标签需在站点联想列表中自行选择。

仅补译文时，可增加 "importMode": "trans_only" 和 "lyricFile": "example_译文.lrc" 两个字段，把文件名改成对应的实际文件名，与一份译文同时导入。JSON 属性之间用逗号分隔。
