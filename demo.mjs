// node demo.mjs <输出目录>  在本地加载已构建的扩展与 Quill，不调用网易云或 AI。
import fs from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const read = file => fs.readFileSync(file, 'utf8').replace(/^(?:\/\/#|\/\*#) sourceMappingURL=.*$/gm, '');
const require = createRequire(import.meta.url);
const quill = file => read(require.resolve('quill/' + file));
const extension = file => read(new URL('./extension/' + file, import.meta.url));
const script = text => '<script>\n' + text.replace(/<\/script/gi, '<\\/script') + '\n</script>';
const hash = '#/wiki/song?songId=100&type=2';

// file: 没有可用于相对地址解析的 origin。只改演示副本中的路由基址。
const bundle = extension('content.js');
const route = 'new URL(parsed.hash.slice(1), parsed.origin)';
if (!bundle.includes(route)) throw new Error('扩展路由已变化，请核对离线演示入口');
const content = bundle.replace(route, "new URL(parsed.hash.slice(1), parsed.protocol === 'file:' ? 'file:///' : parsed.origin)");

function setup(sampleHash) {
  if (!location.hash) location.hash = sampleHash;
  document.documentElement.dataset.ncmWikiAi = 'demo';
  const rows = [
    ['00:02.00', 'Harbor entrance', '港口入口'],
    ['00:06.40', 'North Pier', '北码头'],
    ['00:10.80', 'Ticket office', '售票处', '00:10.800'],
    ['00:14.70', 'Ferry terminal', '渡轮码头'],
    ['00:19.30', 'Old lighthouse', '旧灯塔'],
    ['00:23.90', 'North Pier', '北码头'],
    ['00:28.50', 'Last ferry', '末班渡轮']
  ];
  // 先保留示例答案，再在编辑区留下缺译和重复句异译，供校对和选行演示。
  const examples = new Map(rows.map(([, original, translation]) => [original, translation]));
  rows[3][2] = '';
  rows[5][2] = '北栈桥';
  document.querySelectorAll('.quill').forEach((container, i) => {
    const editor = new Quill(container, { modules: { toolbar: false } });
    container.__quill = editor;
    const text = rows.map(([ts, orig, trans, alt]) =>
      '[' + (i && alt ? alt : ts) + ']' + (i ? trans : orig)).join('\n');
    editor.setText(text, 'silent');
    editor.root.spellcheck = false;
  });
  // 只复用选行及回填事件。不会加载联网代码、接收密钥或为未知句子生成译文。
  document.addEventListener('click', event => {
    const root = document.getElementById('ncm-subtitle-importer-bar')?.shadowRoot;
    const button = root?.querySelector('[data-action="aiTranslate"]');
    if (!button || button.disabled || !event.composedPath().includes(button)) return;
    if (!button.dispatchEvent(new CustomEvent('ncm-ai-prepare', { cancelable: true }))) {
      event.stopPropagation();
      return;
    }
    const lines = JSON.parse(root.querySelector('[data-ai-song]').dataset.origLines);
    const result = lines.every(line => examples.has(line.text))
      ? { transOnly: true, rows: lines.map(line => ({ ...line, translation: examples.get(line.text) })) }
      : { error: '所选行中有示例以外的文字。请只选择 Harbor Walk 的原句。编辑区未修改。' };
    // 等本次点击完成，复用插件自己的快照检查、合并、预览及撤销。
    setTimeout(() => {
      if (button.isConnected) button.dispatchEvent(new CustomEvent('ncm-ai-result', { detail: JSON.stringify(result) }));
    }, 0);
  }, true);
}

function check() {
  const root = document.getElementById('ncm-subtitle-importer-bar')?.shadowRoot;
  const button = root?.querySelector('[data-action="check"]');
  if (!button || button.disabled) throw new Error('校对入口不可用，请检查构建和演示页路由');
  if (location.hash.includes('check=1')) button.click();
}

export const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src blob:; base-uri 'none'; form-action 'none'">
<title>音乐百科 · 歌词校对演示</title>
<style>
${quill('dist/quill.core.css')}
${extension('styles.css')}
*{box-sizing:border-box}
body{margin:0;background:#f5f6f8;color:#212530;font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif}
main{width:min(100%,944px);margin:auto;padding:24px 32px 32px;background:white;min-height:100vh}
header{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
h1{font-size:19px;font-weight:600;margin:0}
header span{color:#515765}header small{margin-left:auto;color:#707786;font-size:12px}
.lyricEdits{display:grid;grid-template-columns:minmax(0,1fr) 1px minmax(0,1fr);border:1px solid #e3e5ea;border-radius:0 0 10px 10px;overflow:hidden}
.editorWrapper{height:202px;min-width:0}
.ql-container{font-family:inherit;font-variant-numeric:tabular-nums;color:#30333b}
@media(max-width:760px){main{padding:14px}header{gap:6px 12px}h1{font-size:16px}.editorWrapper{height:256px}.ql-editor{padding-inline:8px}}
@media(max-width:480px){main{padding:10px 6px}header{padding-inline:4px}}
</style>
</head>
<body>
<main>
  <header><h1>Harbor Walk</h1><small>离线演示 · 无法提交</small></header>
  <input type="hidden" id="songName" value="Harbor Walk">
  <div hidden class="ant-select"><input type="hidden" id="language"><span class="ant-select-selection-item">英语</span></div>
  <div class="lyricEditorWrapper">
    <div class="editors-wrapper">
      <div class="lyricEdits">
        <div class="editorWrapper"><div class="quill"></div></div>
        <div class="line"></div>
        <div class="editorWrapper"><div class="quill"></div></div>
      </div>
    </div>
  </div>
</main>
${script('/*\n' + quill('LICENSE') + '\n*/\n' + quill('dist/quill.core.js'))}
${script('(' + setup + ')(' + JSON.stringify(hash) + ');')}
${script(content)}
${script('(' + check + ')();')}
</body>
</html>
`;

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.argv[2]) throw new Error('用法：node demo.mjs <输出目录>');
  const output = resolve(process.argv[2]);
  fs.mkdirSync(output, { recursive: true });
  const file = resolve(output, 'demo.html');
  fs.writeFileSync(file, html, 'utf8');
  console.log(pathToFileURL(file).href + hash);
}
