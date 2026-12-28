import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import fs from 'node:fs';
import { waitFor, file } from './editor-fixture.mjs';
import { html } from './demo.mjs';

// 在内存加载与分发件相同的 file: 文档，不使用浏览器数据或外部资源。
function demo(t, url = 'file:///demo.html') {
  const unexpected = [];
  const logs = new VirtualConsole();
  logs.on('jsdomError', e => unexpected.push(e.message));
  const { window: w } = new JSDOM(html, {
    url, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: logs,
    beforeParse(win) {
      win.TextDecoder = TextDecoder;
      for (const name of ['fetch', 'prompt', 'open', 'XMLHttpRequest']) {
        win[name] = function () { unexpected.push(name); throw new Error('离线演示意外调用 ' + name); };
      }
    }
  });
  t.after(() => {
    w.dispatchEvent(new w.Event('pagehide'));
    w.close();
    assert.deepEqual(unexpected, []);
  });
  const doc = w.document;
  assert.equal(doc.documentElement.dataset.ncmWikiAi, 'demo');
  assert.match(doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content, /connect-src 'none'/);
  assert.equal(doc.querySelector('script[src]'), null);
  const root = doc.getElementById('ncm-subtitle-importer-bar').shadowRoot;
  const find = selector => root.querySelector(selector);
  const button = action => find('[data-action="' + action + '"]');
  const read = () => Array.from(doc.querySelectorAll('.quill'), c => c.__quill.getText());
  const ready = () => waitFor(() => !button('check').disabled, '离线演示操作结束');
  const select = range => {
    const scope = find('[data-scope]');
    scope.value = 'selected';
    scope.dispatchEvent(new w.Event('change'));
    find('[data-ranges]').value = range;
  };
  const translate = async () => {
    button('aiTranslate').click();
    await waitFor(() => find('.aiFields pre'), '生成示例译文预览');
    return find('.aiFields pre').textContent;
  };
  find('button.moreTools').click();
  button('aiTranslate').closest('details').querySelector('summary').click();
  return { doc, find, button, read, ready, select, translate };
}

test('离线演示 · 用两份站点样例依次拖入、取消、改分栏、确认和导出 LRC', async t => {
  const p = demo(t);
  const win = p.doc.defaultView;
  const before = p.read();
  const drop = async name => {
    const event = new win.Event('drop', { bubbles: true, cancelable: true });
    const srt = file(name, fs.readFileSync(new URL('./docs/' + name, import.meta.url)));
    Object.defineProperty(event, 'dataTransfer', { value: { files: [srt] } });
    p.find('section').dispatchEvent(event);
    await p.ready();
    assert.equal(p.find('.preview').hidden, false);
  };
  const action = async key => {
    const b = p.button(key);
    assert.ok(!b.hidden && !b.disabled, key);
    b.click();
    await p.ready();
  };
  const cells = () => Array.from(p.doc.getElementById('ncm-subtitle-importer-bar').shadowRoot
    .querySelectorAll('.pair[data-time] textarea[data-side]'), el => el.value);
  await drop('harbor.srt');
  const expected = cells();
  assert.equal(expected.length, 14);
  assert.deepEqual(expected.slice(0, 2), ['Harbor entrance', '港口入口']);
  await action('cancel');
  await drop('harbor-zh-first.srt');
  await action('asTransFirst');
  assert.deepEqual(cells(), expected);
  assert.deepEqual(p.read(), before);
  await action('confirm');
  let blob;
  win.URL.createObjectURL = value => { blob = value; return 'blob:example'; };
  win.URL.revokeObjectURL = () => {};
  win.HTMLAnchorElement.prototype.click = function () { assert.match(this.download, /\.lrc$/); };
  await action('lrc');
  const text = await new Promise((resolve, reject) => {
    const reader = new win.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  assert.deepEqual(text.trim().split('\n').map(line => line.slice(line.indexOf(']') + 1)), expected);
  await action('undo');
  assert.deepEqual(p.read(), before);
});

test('离线 AI 助手 · 同页配置示例不索取密钥，联网功能不可用', async t => {
  const p = demo(t);
  assert.match(p.button('aiTranslate').textContent, /示例/);
  for (const name of ['aiRun', 'aiAudio']) {
    const action = p.button(name);
    assert.ok(!action || action.disabled || action.closest('[hidden]'), name);
  }
  p.button('aiConfig').click();
  await p.ready();
  const panel = p.find('[data-ai-settings]');
  assert.ok(panel && !panel.closest('[hidden]'));
  assert.equal(panel.querySelector('input[type=password]:not([readonly]):not([disabled]), iframe'), null);
  assert.doesNotMatch(p.find('[data-ai-song]').closest('.tray').textContent, /未连接 AI 模块/);
});

test('网页预览也标明离线示例，网易云站点不因同名标记切换到示例界面', async t => {
  const preview = demo(t, 'https://preview.example/demo.html');
  assert.equal(preview.button('aiConfig').textContent, '配置示例');
  assert.equal(preview.button('aiAudio').hidden, true);
  assert.match(await preview.translate(), /渡轮码头/);
  const site = demo(t, 'https://music.163.com/');
  assert.equal(site.button('aiConfig').textContent, '配置 API');
  assert.equal(site.button('aiTranslate').textContent, '翻译原词');
  assert.equal(site.button('aiAudio').hidden, false);
});

test('离线 AI 助手 · 只补缺译，保留异译和原时间，预览确认后写入并可撤销', async t => {
  const p = demo(t);
  const before = p.read();
  const expected = before[1].replace('[00:14.70]\n', '[00:14.70]渡轮码头\n');
  assert.notEqual(expected, before[1]);
  assert.equal(await p.translate(), expected.trimEnd());
  assert.deepEqual(p.read(), before);
  p.button('aiApply').click();
  await p.ready();
  assert.equal(p.find('.preview').hidden, false);
  assert.deepEqual(p.read(), before);
  p.button('confirm').click();
  await p.ready();
  assert.deepEqual(p.read(), [before[0], expected]);
  p.button('undo').click();
  await p.ready();
  assert.deepEqual(p.read(), before);
});

test('离线 AI 助手 · 指定行只替换所选原句，未知句子不生成部分结果', async t => {
  const p = demo(t);
  const before = p.read();
  p.select('6');
  assert.equal(await p.translate(), before[1].replace('北栈桥', '北码头').trimEnd());
  assert.deepEqual(p.read(), before);
  p.button('aiCancel').click();
  await p.ready();
  p.doc.querySelector('.quill').__quill.setText(before[0].replace('Ferry terminal', 'Ferry terminal B'), 'user');
  const edited = p.read();
  p.select('4, 6');
  p.button('aiTranslate').click();
  await waitFor(() => p.find('[data-ai-song]').closest('.tray').textContent.includes('示例以外'), '示例外原句提示');
  assert.equal(p.find('.aiFields pre'), null);
  assert.deepEqual(p.read(), edited);
});
