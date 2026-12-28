// 页面脚本 (page-runtime.js) 与隔离 AI 模块 (ai-runtime.js) 各维护一份；
// 构建时自动产出：① 单文件合一油猴脚本 netease-wiki-subtitle-importer.user.js；② Edge/Chrome 扩展 extension/。
import fs from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const NAME = '网易云歌词助手';
const DESC = '把双语 SRT 字幕导入网易云音乐百科，按原文或译文在上分栏，校对时间轴并导出 LRC 歌词。支持同曲译文查询、本地录音对轴、AI 翻译和投稿管理。';
const NAMESPACE = 'https://github.com/YanSGod/netease-wiki-subtitle-importer';
const HOMEPAGE = 'https://github.com/YanSGod/netease-wiki-subtitle-importer';
const SUPPORT = 'https://github.com/YanSGod/netease-wiki-subtitle-importer/issues';
const AUTHOR = 'YanSGod';
const MATCH = 'https://music.163.com/*';

const path = name => new URL(name, import.meta.url);
const read = file => fs.readFileSync(path(file), 'utf8').replace(/\r\n/g, '\n');
const VERSION = JSON.parse(read('package.json')).version;
const lock = JSON.parse(read('package-lock.json'));
assert.equal(lock.version, VERSION);
assert.equal(lock.packages[''].version, VERSION);

const modules = ['comparison.js', 'drafts.js', 'translation.js', 'insights.js', 'queue.js', 'audio-align.js', 'workbench.js'];
const pageCode = read('page-runtime.js').trim().replace('  // @editor-modules',
  () => modules.map(file => read(file).trimEnd()).join('\n\n'));
for (const name of ['createComparison', 'createDrafts', 'selectTranslation','createQueue','createAudioAlign','rankVersions','lyricInsights','createHealth']) {
  assert.ok(pageCode.includes('function ' + name + '('), name + ' 未打包');
}
const aiCode = read('ai-runtime.js').trim();
const optionsHtml = read('ai-options.html');

new vm.Script(pageCode);
new vm.Script(aiCode);
assert.doesNotMatch(pageCode, /(?:\beval\s*\(|new Function\(|\.innerHTML\s*=|\.execCommand\s*\()/);
assert.ok(pageCode.includes("setAttribute('data-ncm-subtitle-importer', '" + VERSION + "')"), 'page-runtime.js 版本号需与 package.json 一致');
assert.ok(optionsHtml.includes(VERSION), 'ai-options.html 版本号需与 package.json 一致');

// 把 page-runtime.js 包成具名函数：在油猴沙箱中注入页面主世界以访问 Quill/React Fiber，同时在沙箱内直接运行 AI 模块；
// 在无 GM_xmlhttpRequest 的测试/主世界环境中则直接执行。
const pageBody = pageCode.replace(/^\(function\s*\(\)\s*\{/, '').replace(/\}\)\(\);\s*$/, '').trim();
const userscript = [
  '// ==UserScript==',
  '// @name         ' + NAME,
  '// @namespace    ' + NAMESPACE,
  '// @version      ' + VERSION,
  '// @description  ' + DESC,
  '// @author       ' + AUTHOR,
  '// @license      MIT',
  '// @homepageURL  ' + HOMEPAGE,
  '// @supportURL   ' + SUPPORT,
  '// @match        ' + MATCH,
  '// @grant        GM_xmlhttpRequest',
  '// @grant        GM_getValue',
  '// @grant        GM_setValue',
  '// @grant        GM_deleteValue',
  '// @connect      *',
  '// @run-at       document-idle',
  '// ==/UserScript==',
  '',
  'function __ncmWikiImporterMain() {',
  pageBody,
  '}',
  '',
  'if (typeof GM_xmlhttpRequest === "function") {',
  '  // 1) 在油猴隔离沙箱内启动 AI 与免密检索模块（密钥与跨域请求与网页隔离）',
  aiCode,
  '  // 2) 将歌词/百科编辑器工具栏注入页面主世界以原生访问 Quill 与 React 状态',
  '  if (!document.documentElement.hasAttribute("data-ncm-subtitle-importer")) {',
  '    const s = document.createElement("script");',
  '    s.textContent = "(" + __ncmWikiImporterMain.toString() + ")();";',
  '    (document.head || document.documentElement).appendChild(s);',
  '    s.remove();',
  '  }',
  '} else {',
  '  __ncmWikiImporterMain();',
  '}',
  ''
].join('\n');

new vm.Script(userscript);

const manifest = {
  manifest_version: 3,
  name: NAME,
  version: VERSION,
  description: DESC,
  permissions: ['storage'],
  host_permissions: [
    'https://music.163.com/*',
    'https://itunes.apple.com/*',
    'https://musicbrainz.org/*',
    'https://en.wikipedia.org/*'
  ],
  optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*'],
  background: { service_worker: 'ai.js' },
  action: {
    default_popup: 'ai-options.html',
    default_title: NAME + '设置'
  },
  options_page: 'ai-options.html',
  web_accessible_resources: [{ resources: ['ai-options.html'], matches: [MATCH] }],
  content_scripts: [{
    matches: [MATCH],
    all_frames: true,
    world: 'MAIN',
    js: ['content.js'],
    css: ['styles.css'],
    run_at: 'document_idle'
  }, {
    matches: [MATCH],
    all_frames: true,
    world: 'ISOLATED',
    js: ['ai.js'],
    run_at: 'document_idle'
  }]
};

const outputs = {
  'docs/harbor.srt': read('examples/harbor.srt'),
  'docs/harbor-zh-first.srt': read('examples/harbor-zh-first.srt'),
  'netease-wiki-subtitle-importer.user.js': userscript,
  'extension/content.js': pageCode + '\n',
  'extension/ai.js': aiCode + '\n',
  'extension/ai-options.html': optionsHtml,
  'extension/styles.css': '/* 仅约束容器。工具栏的控件样式保留在 Shadow DOM。 */\n#ncm-subtitle-importer-bar { display: block; min-width: 0; max-width: 100%; }\n',
  'extension/manifest.json': JSON.stringify(manifest, null, 2) + '\n'
};

const check = process.argv.includes('--check');
if (!check) for (const dir of ['extension/', 'docs/']) fs.mkdirSync(path(dir), { recursive: true });
for (const [file, text] of Object.entries(outputs)) {
  if (!check) fs.writeFileSync(path(file), text);
  assert.ok(read(file) === text, file + ' 不同步，请先核对差异，再运行 node build.mjs');
}
console.log(VERSION, check ? '单文件油猴与扩展一致' : '单文件油猴与扩展已同步并回读');
