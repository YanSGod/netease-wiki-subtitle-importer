import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { readFixture } from './fixtures.mjs';

const require = createRequire(import.meta.url);
const script = fs.readFileSync(new URL('./netease-wiki-subtitle-importer.user.js',import.meta.url),'utf8');
const quillCode = fs.readFileSync(require.resolve('quill/dist/quill.core.js'), 'utf8');
const base = 'https://music.163.com/';
const wiki = id => 'wiki/song?songId=' + id + '&type=2';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, label, timeout = 2500) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    if (fn()) return;
    await delay(15);
  }
  assert.fail('等待超时 ' + label);
}

function file(name, text) {
  const bytes = typeof text === 'string' ? Buffer.from(text) : text;
  return { name, size: bytes.length, arrayBuffer: async () => bytes };
}
function fixture(key, ext = 'lrc') {
  const { name, bytes } = readFixture(key, ext);
  return file(name, bytes);
}

function page(t, { id = '100', frame = false, second = true, fiber = false, delayAdd = 0, quick = true } = {}) {
  const path = wiki(id);
  const dom = new JSDOM(frame ? '<iframe id="g_iframe" src="/' + path + '"></iframe>' : '', {
    url: base + '#/' + path, runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = frame ? dom.window.document.querySelector('iframe').contentWindow : dom.window;
  t.after(() => {
    w.dispatchEvent(new w.Event('pagehide'));
    if (frame) dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    dom.window.close();
  });
  const doc = w.document;
  if (!doc.body) { doc.open(); doc.write('<!doctype html><body></body>'); doc.close(); }
  doc.body.innerHTML = '<main><div class="editors-wrapper"><div class="lyricEdits"></div><div class="tLyric"><button class="tLyricBtn">添加双语</button></div></div></main>';
  Object.assign(w, { TextDecoder, TextEncoder });
  w.eval(quillCode);
  const wrapper = doc.querySelector('.editors-wrapper');
  const storage = [], events = [];
  function addEditor() {
    const container = doc.createElement('div');
    doc.querySelector('.lyricEdits').append(container);
    const q = new w.Quill(container, { modules: { toolbar: false } });
    if (fiber) {
      container.__reactFiber$test = { return: { stateNode: { getEditor: () => q } } };
    } else container.__quill = q;
    const i = storage.length;
    storage.push('');
    q.on('text-change', (_d, _old, source) => {
      events.push({ i, source });
      if (source === 'user') storage[i] = q.getText().slice(0,-1);
    });
    q.root.addEventListener('blur', () => {
      if (storage[i] !== q.getText().slice(0,-1)) q.setText(storage[i], 'api');
    });
    return q;
  }
  const editors = [addEditor()];
  if (second) editors.push(addEditor());
  doc.querySelector('.tLyricBtn').onclick = () => w.setTimeout(() => editors.push(addEditor()), delayAdd);
  if (frame) dom.window.eval(script);
  w.eval(script);
  const root = () => doc.getElementById('ncm-subtitle-importer-bar').shadowRoot;
  if (quick) root().querySelector("[data-quick]").checked = true;
  const status = () => root().querySelector('output').textContent;
  const button = key => root().querySelector('[data-action="' + key + '"]');
  const click = key => button(key).click();
  function drop(...files) {
    const event = new w.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files } });
    root().querySelector('section').dispatchEvent(event);
    assert.ok(event.defaultPrevented);
  }
  const ready = async () => waitFor(() => !button('check').disabled, '等待操作完成');
  return { dom,w,doc,wrapper,editors,addEditor,root,button,click,drop,ready,status,storage,events };
}

export { page, waitFor, delay, file, script, fixture, wiki, base };
