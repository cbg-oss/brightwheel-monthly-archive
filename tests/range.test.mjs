import assert from 'node:assert/strict';

class Element {
  constructor() {
    this.children = [];
    this.listeners = new Map();
    this.disabled = false;
    this.textContent = '';
  }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  async click() { await this.listeners.get('click')(); }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  querySelector() { return this.summary ??= new Element(); }
}

const elements = new Map();
const element = selector => {
  if (!elements.has(selector)) elements.set(selector, new Element());
  return elements.get(selector);
};
globalThis.document = {querySelector: element, createElement: () => new Element()};
globalThis.localStorage = new Map();
globalThis.localStorage.getItem = key => localStorage.get(key);
globalThis.localStorage.setItem = (key, value) => localStorage.set(key, value);
localStorage.setItem('archive-month', '2025-04');
element('#kind').value = 'auto';

const tab = {id: 1, url: 'https://schools.mybrightwheel.com/students/synthetic/feed'};
let filter = {start: '2025-04-01', end: '2025-04-30'};
let inspections = 0;
const posts = ['2025-04-01', '2025-04-03', '2025-04-29', '2025-05-01'].map(date => ({
  date, time: '12:01', caption: '', kind: 'photo', urls: ['https://cdn.mybrightwheel.com/' + date + '.jpg'],
  unmatchedMedia: 0,
}));
globalThis.chrome = {
  tabs: {query: async () => [tab], get: async () => tab},
  scripting: {
    async executeScript({args: [command]}) {
      if (command === 'inspect') inspections++;
      const results = {
        filter, activity: 'photo', inspect: {days: posts.map(post => post.date), posts}, advance: {advanced: false},
      };
      return [{result: results[command]}];
    },
  },
};
globalThis.setTimeout = resolve => queueMicrotask(resolve);
await import('../extension/panel.mjs');
await element('#scan').click();
assert.match(element('#status').textContent, /2 photo\(s\) ready across 2 date\(s\)/);
assert.match(element('#status').textContent, /2 post\(s\) skipped outside 04\/02\/2025 to 04\/30\/2025/);
assert.equal(element('#save').disabled, false);
assert.deepEqual(element('#date-counts').children.map(child => child.textContent), ['2025-04-03 · 1', '2025-04-29 · 1']);

filter = {start: '2025-04-04', end: '2025-05-02'};
await element('#scan').click();
assert.match(element('#status').textContent, /covers only 04\/04\/2025 to 04\/30\/2025/);
assert.match(element('#status').textContent, /1 photo\(s\) ready across 1 date\(s\)/);
assert.equal(element('#save').disabled, false);

filter = {start: '2025-05-01', end: '2025-05-31'};
const prior = inspections;
await element('#scan').click();
assert.match(element('#status').textContent, /outside the selected archive dates/);
assert.equal(inspections, prior);
assert.equal(element('#save').disabled, true);
console.log('PASS April 1–30, sparse posting days, partial overlap, and disjoint filter');
