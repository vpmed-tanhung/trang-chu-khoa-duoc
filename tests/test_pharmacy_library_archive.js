const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const library = fs.readFileSync(require.resolve('../assets/pharmacy-library.js'), 'utf8');

class Element extends EventTarget {
  constructor(textContent = '', value = '') {
    super();
    this.children = [];
    this.dataset = {};
    this.files = [];
    this.textContent = textContent;
    this.value = value;
  }
  get childElementCount() { return this.children.length; }
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = children; }
  replaceWith() {}
  setAttribute() {}
  removeAttribute() {}
  querySelector() { return new Element(); }
}

function openLibrary(readRows) {
  const elements = new Map();
  const element = key => {
    if (!elements.has(key)) elements.set(key, new Element());
    return elements.get(key);
  };
  const panel = new Element();
  panel.dataset.documentsKind = 'bulletin';
  panel.querySelector = element;
  element('[data-library-result-count]').parentElement = new Element();
  const document = new EventTarget();
  document.getElementById = element;
  document.querySelector = element;
  document.querySelectorAll = selector => selector === '[data-documents-kind]' ? [panel] : [];
  let approved = false;
  document.documentElement = {classList: {contains: () => !approved}};
  document.createElement = () => new Element();

  const client = {
    from: () => ({
      select: fields => ({
        in() { return this; },
        order() { return this; },
        async range(start, end) {
          const rows = readRows().filter(record => fields.includes('file_name') || record.public);
          return {data: rows.slice(start, end + 1)};
        }
      })
    })
  };
  const window = new EventTarget();
  let sync;
  window.setInterval = callback => { sync = callback; };
  window.setTimeout = () => {};
  window.VPMED_PUBLIC_LIBRARY_CLIENT = client;
  vm.runInNewContext(library, {
    document, window, navigator:{onLine:true}, Option:Element,
    fetch: async () => ({ok:true, json:async () => ({alerts:[]})})
  });
  return {
    element,
    signIn() {
      approved = true;
      window.dispatchEvent(new CustomEvent('vpmed-auth-ready', {detail:{client,profile:{status:'approved'}}}));
    },
    sync: () => sync(),
    sidebar: id => element(id).children.map(item => item.children[0]),
    results: () => element('[data-library-list]').children.map(item => item.children[1]?.children[0].textContent)
  };
}

function record(kind, category, title, created_at, document_date, isPublic) {
  return {id:title,kind,category,title,created_at,document_date,public:isPublic,file_size:200};
}

const waitForRender = () => new Promise(setImmediate);

(async () => {
  const rows = [
    record('bulletin','Bản tin Dược','Bản tin tháng 9','2026-09-12T04:32:22Z','2026-09-12',true),
    record('guide','Hướng dẫn sử dụng','Hướng dẫn tháng 12','2026-11-30T17:00:00Z',null,true),
    record('drug','Thông tin thuốc','Thuốc vừa thêm','2026-12-02T10:30:15Z',null,false)
  ];
  const site = openLibrary(() => rows);
  const recent = () => site.sidebar('library-bulletin-recent').map(link => link.textContent);
  const archives = () => site.sidebar('library-bulletin-archives');
  const months = () => archives().map(link => link.textContent);
  const chooseDecember = () => archives()[0].dispatchEvent(new Event('click'));
  await waitForRender();
  assert.deepEqual(recent(), ['Hướng dẫn tháng 12','Bản tin tháng 9']);
  assert.deepEqual(months(), ['Tháng 12/2026 (1)','Tháng 09/2026 (1)']);
  chooseDecember();
  assert.deepEqual(site.results(), ['Hướng dẫn tháng 12']);

  site.signIn();
  await waitForRender();
  assert.deepEqual(recent(), ['Thuốc vừa thêm','Hướng dẫn tháng 12','Bản tin tháng 9']);
  assert.deepEqual(months(), ['Tháng 12/2026 (2)','Tháng 09/2026 (1)']);
  assert.deepEqual(site.results(), ['Thuốc vừa thêm','Hướng dẫn tháng 12']);
  const category = site.element('[data-library-category]');
  assert(category.children.some(option => option.value === 'Thông tin thuốc'));
  category.value = 'Thông tin thuốc';
  category.dispatchEvent(new Event('change'));
  assert.deepEqual(site.results(), ['Thuốc vừa thêm']);

  rows.push(record('drug','Thông tin thuốc','Thuốc thứ hai','2026-12-02T10:31:00Z',null,false));
  site.sync();
  await waitForRender();
  assert.equal(recent()[0], 'Thuốc thứ hai');
  assert.equal(months()[0], 'Tháng 12/2026 (3)');
  assert.deepEqual(site.results(), ['Thuốc thứ hai','Thuốc vừa thêm']);

  site.element('[data-library-clear-month]').dispatchEvent(new Event('click'));
  assert.equal(category.value, '');
  assert.deepEqual(site.results(), ['Bản tin tháng 9']);
  console.log('Archive and recent documents use the full visible library.');
})().catch(error => { console.error(error); process.exitCode = 1; });
