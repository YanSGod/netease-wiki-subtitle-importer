import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const code = fs.readFileSync(new URL('./drafts.js', import.meta.url), 'utf8');
const key = id => 'ncm-wiki:drafts:v2:' + id;

function setup(t) {
  const dom = new JSDOM('<div id="host"></div><div class="lyricEdits"><div class="ql-editor"></div></div>', {
    url: 'https://music.163.com/', runScripts: 'outside-only'
  });
  const w = dom.window;
  const host = w.document.querySelector('#host').attachShadow({ mode: 'open' });
  const createDrafts = w.eval('(' + code + ')');
  const timers = new Map();
  let seq = 0, drafts, active;
  w.setTimeout = (fn, ms) => { timers.set(++seq, { fn, ms }); return seq; };
  w.clearTimeout = id => timers.delete(id);
  const flush = (max = Infinity) => {
    for (const [id, { fn, ms }] of [...timers]) {
      if (ms > max) continue;
      timers.delete(id);
      fn();
    }
  };
  const local = w.localStorage;
  const screen = {
    w, host, local, flush, warnings: [], previews: [], text: ['初始值', ''], confirm: true,
    mount(id = '101') {
      drafts?.destroy();
      active = id;
      drafts = createDrafts({
        host, songId: id,
        read() { if (active !== id) throw new Error('已切歌'); return screen.text; },
        say(message, level) { screen.warnings.push([message, level]); },
        preview(pair) { screen.previews.push([...pair]); }
      });
    },
    leave() { active = null; },
    destroy() { drafts.destroy(); },
    changed(user) { drafts.changed(user); },
    input() {
      w.document.querySelector('.ql-editor').dispatchEvent(new w.Event('input', { bubbles: true }));
      flush(0);
    },
    toggle() { host.querySelector('input').click(); },
    click(action) { host.querySelector('[data-draft="' + action + '"]').click(); },
    get history() { return JSON.parse(local.getItem(key(active)) || '[]'); },
    get status() { return host.querySelector('[role=status]').textContent; }
  };
  w.confirm = () => screen.confirm;
  t.after(() => { screen.destroy(); dom.window.close(); });
  screen.mount();
  return screen;
}

test('手动保存按曲目隔离、去重并保留最近 5 版，比较和预览不直接写入', t => {
  const p = setup(t);
  p.changed(true);
  p.input();
  p.flush();
  assert.equal(p.local.length, 0);
  for (let i = 0; i < 6; i++) {
    p.text = ['测试' + i, '<img src=x>'];
    p.click('save');
  }
  p.click('save');
  assert.match(p.status, /无需重复/);
  assert.deepEqual(p.history.map(v => v.text[0]), ['测试5', '测试4', '测试3', '测试2', '测试1']);
  p.mount('202');
  assert.deepEqual(p.history, []);
  p.mount('101');
  p.host.querySelector('select').selectedIndex = 4;
  p.text = ['不同', '另一个值'];
  p.click('compare');
  assert.match(p.host.querySelector('.diff').textContent, /测试1/);
  assert.equal(p.host.querySelector('img'), null);
  assert.deepEqual(p.previews, []);
  p.click('preview');
  assert.deepEqual(p.previews, [['测试1', '<img src=x>']]);
  assert.deepEqual(p.text, ['不同', '另一个值']);
  p.text[0] = '继续修改';
  p.changed();
  assert.equal(p.host.querySelector('.diff').hidden, true);
});

test('自动保存须主动开启，首屏和异步加载不入库，连续输入合并，手动版本单独保留', t => {
  const p = setup(t);
  p.toggle();
  p.mount('101');
  p.changed();
  p.text = ['异步加载', ''];
  p.changed();
  p.flush();
  assert.deepEqual(p.history, []);
  p.text = ['键入', ''];
  p.input();
  assert.deepEqual(p.history, []);
  p.text = ['键入完成', ''];
  p.input();
  p.flush();
  assert.deepEqual(p.history[0].text, p.text);
  p.text = ['程序写入', '两栏都通过回读'];
  p.changed(true);
  p.flush();
  assert.equal(p.history.length, 1);
  assert.deepEqual(p.history[0].text, p.text);
  p.click('save');
  assert.equal(p.history[0].auto, false);
  p.text = ['手改', ''];
  p.changed(true);
  p.flush();
  assert.equal(p.history.length, 2);
  p.text = ['', ''];
  p.input();
  p.flush();
  assert.equal(p.history[0].text[0], '手改');
  p.text = ['关闭前的输入', ''];
  p.input();
  p.toggle();
  p.flush();
  assert.equal(p.history[0].text[0], '手改');
  p.mount();
  assert.equal(p.host.querySelector('input').checked, false);
});

test('切歌时只保存已确认的旧页面快照，旧控件和计时器失效', t => {
  const p = setup(t);
  const save = p.host.querySelector('[data-draft=save]');
  p.toggle();
  p.text = ['第一首', '译文 A'];
  p.input();
  p.leave();
  p.text = ['第二首', '译文 B'];
  p.changed(true);
  p.click('save');
  assert.match(p.status, /已切歌/);
  p.mount('202');
  save.click();
  p.flush();
  assert.deepEqual(JSON.parse(p.local.getItem(key('101')))[0].text, ['第一首', '译文 A']);
  assert.deepEqual(p.history, []);
  p.input();
  p.flush();
  assert.deepEqual(p.history[0].text, ['第二首', '译文 B']);
});

test('删除需确认，按版本、当前歌曲或全部清理，不影响编辑区、设置和其他站点键', t => {
  const p = setup(t);
  p.local.setItem(key('other'), '必须保留');
  p.toggle();
  p.click('save');
  p.mount('202');
  p.text = ['甲', ''];
  p.click('save');
  p.text = ['乙', ''];
  p.click('save');
  p.confirm = false;
  p.click('clearAll');
  assert.equal(p.history.length, 2);
  p.confirm = true;
  p.click('remove');
  assert.equal(p.history[0].text[0], '甲');
  p.input();
  p.click('clear');
  p.flush();
  assert.deepEqual(p.history, []);
  assert.ok(p.local.getItem(key('101')));
  p.click('clearAll');
  assert.equal(p.local.getItem(key('101')), null);
  assert.equal(p.local.getItem(key('other')), '必须保留');
  assert.equal(p.local.getItem(key('auto')), '1');
  assert.deepEqual(p.text, ['乙', '']);
});

test('其他标签页清空草稿时，不用旧快照恢复、回填或覆盖', t => {
  const p = setup(t);
  p.toggle();
  p.click('save');
  p.local.removeItem(key('101'));
  p.click('preview');
  assert.deepEqual(p.previews, []);
  assert.match(p.status, /其他页面/);
  p.click('save');
  p.text = ['新的修改', ''];
  p.input();
  p.local.removeItem(key('101'));
  p.w.dispatchEvent(new p.w.StorageEvent('storage', { key: key('101') }));
  p.flush();
  assert.deepEqual(p.history, []);
});

test('存储配额不足、记录损坏及浏览器禁用存储时不破坏原有数据', t => {
  const p = setup(t);
  p.click('save');
  const before = p.local.getItem(key('101'));
  p.text = ['新草稿', ''];
  const proto = p.w.Storage.prototype;
  const write = proto.setItem;
  proto.setItem = () => { throw new p.w.DOMException('quota', 'QuotaExceededError'); };
  p.click('save');
  assert.match(p.status, /空间不足/);
  assert.equal(p.local.getItem(key('101')), before);
  proto.setItem = write;
  p.local.setItem(key('101'), '{');
  p.mount();
  p.click('save');
  assert.equal(p.local.getItem(key('101')), '{');
  p.click('clear');
  assert.deepEqual(p.history, []);
  Object.defineProperty(p.w, 'localStorage', { get() { throw new p.w.DOMException('denied', 'SecurityError'); } });
  p.mount();
  assert.match(p.status, /不可用/);
  p.click('save');
  assert.match(p.status, /无法保存/);
});
