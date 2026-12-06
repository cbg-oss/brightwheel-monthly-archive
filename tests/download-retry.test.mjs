import assert from 'node:assert/strict';

class Element {
  constructor() {
    this.children = [];
    this.listeners = new Map();
    this.textContent = '';
  }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  async click() { await this.listeners.get('click')(); }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  querySelector() { return this.summary ??= new Element(); }
}
const elements = new Map();
const element = id => {
  if (!elements.has(id)) elements.set(id, new Element());
  return elements.get(id);
};
globalThis.document = {querySelector: element, createElement: () => new Element()};
globalThis.localStorage = {getItem: () => '2025-04', setItem() {}};
globalThis.setTimeout = callback => queueMicrotask(callback);
Object.defineProperty(globalThis, 'navigator', {value: {locks: {request: async (_lock, task) => task()}}});
element('#kind').value = 'photo';

const requests = [];
const month = '2025-04';
const tab = {id: 1, url: 'https://schools.mybrightwheel.com/students/synthetic/feed'};
const entries = ['2025-04-10', '2025-04-14', '2025-04-15'].map((date, index) => ({
  date, time: '11:13', caption: 'Synthetic caption', kind: 'photo', unmatchedMedia: 0,
  urls: ['https://cdn.mybrightwheel.com/' + (index + 1) + '.jpg?Signature=initial'],
}));
const scope = {start: '2025-04-02', end: '2025-04-30'};
const calls = {reset: 0, advance: 0, inspect: 0};
globalThis.chrome = {
  tabs: {query: async () => [tab], get: async () => tab},
  scripting: {async executeScript({args: [command]}) {
    if (command in calls) calls[command]++;
    return [{result: {
      filter: scope, activity: 'photo', inspect: {posts: entries, days: entries.map(entry => entry.date)},
      advance: {advanced: false},
    }[command]}];
  }},
};

const files = new Map();
const firstFilename = '2025-04-10_11-13.jpg';
let writesFail = 1;
const directory = {
  async getFileHandle(name, {create = false} = {}) {
    if (!files.has(name)) {
      if (!create) throw new DOMException('missing', 'NotFoundError');
      files.set(name, new Uint8Array());
    }
    return {
      async getFile() { return new File([files.get(name)], name); },
      async createWritable() {
        let contents;
        return {
          async write(value) { contents = value; },
          async close() {
            if (name === firstFilename && writesFail-- > 0) throw new DOMException('test failure', 'NoModificationAllowedError');
            files.set(name, contents);
          },
          async abort() {},
        };
      },
    };
  },
};
let picked = 0;
globalThis.window = {showDirectoryPicker: async () => {
  picked++;
  return {async getDirectoryHandle(name) { assert.equal(name, month); return directory; }};
}};
globalThis.fetch = async url => {
  assert.equal(url.origin, 'https://cdn.mybrightwheel.com');
  requests.push(url.pathname);
  if (url.pathname === '/2.jpg' && url.searchParams.get('Signature') === 'initial') return new Response(null, {status: 403});
  return new Response(Uint8Array.of(255, 216, 255, 224));
};

await import('../extension/panel.mjs');
await element('#scan').click();
const pagination = [calls.reset, calls.advance];
await element('#save').click();
assert.deepEqual(requests, ['/1.jpg', '/2.jpg', '/3.jpg', '/1.jpg']);
assert.match(element('#status').textContent, /2 new, 0 already saved, 1 failed/);
assert.match(element('#status').textContent, /Recovered on retry: 1/);
assert.match(element('#status').textContent, /2025-04-14 11:13.*HTTP 403/);
assert.doesNotMatch(element('#status').textContent, /Signature=|cdn\.mybrightwheel/);
assert.equal(element('#retry').hidden, false);
assert.equal(files.has('2025-04-10_11-13-02.jpg'), false);
assert.equal(Object.values(JSON.parse(files.get('archive-index.json')).media).filter(item => item.pending).length, 0);

await element('#retry').click();
assert.equal(requests.length, 4, 'same expired link must not be fetched again');
entries[1].urls[0] = entries[1].urls[0].replace('initial', 'renewed');
await element('#retry').click();
assert.deepEqual(requests, ['/1.jpg', '/2.jpg', '/3.jpg', '/1.jpg', '/2.jpg']);
assert.match(element('#status').textContent, /3 new, 0 already saved, 0 failed/);
assert.equal(element('#retry').hidden, true);
assert.deepEqual([calls.reset, calls.advance], pagination);
assert.equal(picked, 1);
assert.match(files.get('captions.csv'), /2025-04-14_11-13.jpg/);
console.log('PASS automatic write retry, same-file recovery, safe error summaries, and targeted retry with refreshed URL');
