/* Thông tin thuốc, hướng dẫn sử dụng và bản tin dùng chung tài khoản VPMED. */
(() => {
  'use strict';
  const TABLE = 'pharmacy_documents';
  const BUCKET = 'pharmacy-pdfs';
  const MAX_BYTES = 20 * 1024 * 1024;
  const PAGE_SIZE = 6;
  const REFRESH_INTERVAL_MS = 60 * 1000;
  const PDF_URL_TTL_SECONDS = 3600;
  const PDF_URL_RENEWAL_MS = 5 * 60 * 1000;
  const INTERACTION_CATEGORY = 'Tương tác thuốc';
  const INTERACTION_BULLETIN_ID = 'a787af00-1f05-5b9d-bbc9-484df524b84c';
  const PUBLIC_CATEGORIES = {bulletin:['Bản tin Dược'], guide:['Hướng dẫn sử dụng']};
  const PUBLIC_FIELDS = 'id,kind,title,summary,category,file_size,storage_path,created_at,document_date';
  const archiveMonth = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit'});
  const KINDS = {
    drug: {title:'Thông tin thuốc', categories:['Thông tin thuốc','Tờ hướng dẫn sử dụng thuốc','Cảnh báo an toàn']},
    guide: {title:'Hướng dẫn sử dụng', categories:['Hướng dẫn sử dụng','Quy trình thao tác','Hướng dẫn phần mềm']},
    bulletin: {title:'Bản tin Dược', categories:['Cảnh báo an toàn',INTERACTION_CATEGORY,'Thông báo nội bộ','Bản tin Dược']}
  };
  // Hai PDF nguồn được mở riêng để giữ nguyên bản có chữ ký.
  const GUIDE_BY_SIGNED_FILE = new Map([
    ['BFS-DEPARA.pdf', 'BFS-DEPARA_HDSD.pdf'],
    ['Meropenem 1g.pdf', 'Meropenem_1g_HDSD.pdf'],
    ['Metformin 500.pdf', 'Metformin 500 - VN-20289-17.pdf'],
    ['Minicef 400mg.pdf', 'Minicef_400mg_HDSD.pdf'],
    ['Pharmox IMP 500mg.pdf', 'PHARMOX_IMP_500mg_HDSD.pdf'],
    ['SADAPRON TABLETS.pdf', 'Sadapron_HDSD.pdf'],
    ['Thuốc REAMBERIN 1,5%.pdf', 'ThuốcREAMBERIN 1,5%.pdf'],
    ['Thuốc kháng sinh Cefoperazon 1000 mg.pdf', 'Cefoperazone_HDSD.pdf'],
    ['Thuốc xịt mũi BENITA.pdf', 'Benita - VD-23879-15.pdf']
  ]);
  let auth = null, records = [], loading = false, loadError = '', loadSequence = 0;
  let refreshing = false, recordSnapshot = '';
  let uploadBusy = false, uploadKind = 'bulletin', fileSequence = 0, previewUrl = '', editingRecord = null;
  const panels = new Map();
  const signedPdfs = new Map();
  const signingPaths = new Set();
  let pdfLinkTimer, pdfLinkGeneration = 0;
  const uploadDialog = document.getElementById('library-upload-dialog');
  const uploadForm = document.getElementById('library-upload-form');
  const fileInput = document.getElementById('library-pdf-file');
  const previewButton = document.getElementById('library-preview-button');
  const formStatus = document.getElementById('library-upload-status');
  const $ = (id) => document.getElementById(id);
  const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase();
  const isAdmin = () => auth?.canEditContent === true && auth?.profile?.status === 'approved';
  const readClient = () => auth?.client || window.VPMED_PUBLIC_LIBRARY_CLIENT;
  const categoriesFor = (kind) => auth ? KINDS[kind].categories : PUBLIC_CATEGORIES[kind] || [];
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (text, className, action) => {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  };
  function pdfLink(label, className) {
    const link = node('a',className,label);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.addEventListener('click', (event) => {
      const path = link.dataset.libraryPdfPath;
      if (!path || signedPdfs.get(path)?.expiresAt > Date.now()) return;
      event.preventDefault();
      applyPdfHref(link, '');
      schedulePdfLinks();
      window.VPMED_PLATFORM?.toast('Đang chuẩn bị liên kết PDF. Vui lòng bấm lại sau giây lát.',{tone:'info'});
    });
    return link;
  }
  function applyPdfHref(link, href) {
    if (href) {
      link.href = href;
      link.removeAttribute('aria-disabled');
    } else {
      link.removeAttribute('href');
      link.setAttribute('aria-disabled','true');
    }
  }
  function attachPdfPath(link, path) {
    link.dataset.libraryPdfPath = path;
    const cached = signedPdfs.get(path);
    applyPdfHref(link, cached?.expiresAt > Date.now() ? cached.url : '');
    schedulePdfLinks();
  }
  function schedulePdfLinks() {
    if (pdfLinkTimer !== undefined) return;
    pdfLinkTimer = window.setTimeout(() => {
      pdfLinkTimer = undefined;
      preparePdfLinks();
    }, 0);
  }
  async function preparePdfLinks() {
    const client = readClient();
    if (!client) return;
    const requestedPaths = new Set();
    const now = Date.now();
    for (const link of document.querySelectorAll('a[data-library-pdf-path]')) {
      const path = link.dataset.libraryPdfPath;
      const cached = signedPdfs.get(path);
      applyPdfHref(link, cached?.expiresAt > now ? cached.url : '');
      if (signingPaths.has(path) || cached?.expiresAt > now + PDF_URL_RENEWAL_MS) continue;
      requestedPaths.add(path);
    }
    const paths = [...requestedPaths];
    if (!paths.length) return;
    paths.forEach(path => signingPaths.add(path));
    const generation = pdfLinkGeneration;
    try {
      const {data,error} = await client.storage.from(BUCKET).createSignedUrls(paths,PDF_URL_TTL_SECONDS);
      if (error || generation !== pdfLinkGeneration) return;
      for (const result of data || []) {
        if (requestedPaths.has(result.path) && result.signedUrl && !result.error) {
          signedPdfs.set(result.path, {url:result.signedUrl,expiresAt:now + PDF_URL_TTL_SECONDS * 1000});
        }
      }
      for (const link of document.querySelectorAll('a[data-library-pdf-path]')) {
        const signed = signedPdfs.get(link.dataset.libraryPdfPath);
        if (signed?.expiresAt > Date.now()) applyPdfHref(link,signed.url);
      }
    } catch (error) {
      // The library's refresh control also retries preparing PDF links.
    } finally {
      if (generation === pdfLinkGeneration) paths.forEach(path => signingPaths.delete(path));
    }
  }
  function clearSignedPdfs() {
    pdfLinkGeneration++;
    signedPdfs.clear();
    signingPaths.clear();
    document.querySelectorAll('a[data-library-pdf-path]').forEach(link => applyPdfHref(link,''));
  }
  const previewLink = pdfLink(previewButton.textContent,previewButton.className);
  previewLink.id = previewButton.id;
  previewButton.replaceWith(previewLink);
  function updatePreviewLink() {
    delete previewLink.dataset.libraryPdfPath;
    if (!uploadBusy && !previewUrl && editingRecord?.storage_path) {
      attachPdfPath(previewLink,editingRecord.storage_path);
    } else {
      applyPdfHref(previewLink,uploadBusy ? '' : previewUrl);
    }
  }
  function releasePreviewUrl() {
    if (!previewUrl) return;
    const openedUrl = previewUrl;
    previewUrl = '';
    // Give the newly opened tab time to load the file before releasing it.
    window.setTimeout(() => URL.revokeObjectURL(openedUrl),30000);
  }
  updatePreviewLink();
  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('vi-VN', {timeZone:'Asia/Ho_Chi_Minh'});
  }
  function monthKey(value) {
    return archiveMonth.format(new Date(value));
  }
  function documentDate(record) {
    return record.document_date || record.created_at;
  }
  function errorMessage(error) {
    if (['42P01','PGRST205'].includes(error?.code)) return 'Thư mục tài liệu chưa được khởi tạo. Vui lòng liên hệ quản trị viên.';
    if (error?.code === 'CONFLICT') return 'Tài liệu đã được cập nhật ở phiên khác. Làm mới danh sách trước khi sửa tiếp.';
    if (['42501','PGRST301'].includes(error?.code) || error?.status === 403) return 'Tài khoản chưa có quyền biên tập nội dung.';
    return 'Không kết nối được kho tài liệu. Vui lòng kiểm tra mạng và thử lại.';
  }
  function updateAdminControls() {
    document.querySelectorAll('[data-library-upload]').forEach((element) => {element.hidden = !isAdmin();});
  }
  async function refresh({background = false} = {}) {
    if (background && refreshing) return;
    const client = readClient();
    if (!client) {
      if (!background) {loadError = 'Cần kết nối mạng để tải tài liệu.';renderAll();}
      return;
    }
    const guest = !auth;
    const sequence = ++loadSequence;
    refreshing = true;
    if (!background) {loading = true; loadError = ''; renderAll();}
    let changed = false;
    try {
      const all = [];
      for (let offset = 0; ; offset += 200) {
        let query = client.from(TABLE).select(guest ? PUBLIC_FIELDS : PUBLIC_FIELDS+',file_name,keywords,author,revision,updated_at,interaction_pairs');
        if (guest) query = query.in('kind',Object.keys(PUBLIC_CATEGORIES)).in('category',Object.values(PUBLIC_CATEGORIES).flat());
        const result = await query.order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+199);
        if (sequence !== loadSequence) return;
        if (result.error) throw result.error;
        all.push(...result.data);
        if (result.data.length < 200) break;
      }
      const visible = guest ? all.filter(publicRecord) : all;
      const snapshot = JSON.stringify(visible);
      changed = snapshot !== recordSnapshot || Boolean(loadError);
      if (changed) {
        recordSnapshot = snapshot;
        records = visible.sort((a,b) => new Date(documentDate(b)) - new Date(documentDate(a)));
        loadError = '';
      }
    } catch (error) {
      if (sequence === loadSequence && !background) loadError = errorMessage(error);
    } finally {
      if (sequence === loadSequence) {
        refreshing = false;
        loading = false;
        if (!background || changed) renderAll();
      }
    }
  }
  function emptyState(container, title, message, retry) {
    const state = node('div','library-empty');
    state.append(node('b','',title));
    if (message) state.append(node('p','',message));
    if (retry) state.append(button('Thử lại','btn btn-soft',retry));
    container.replaceChildren(state);
  }
  function panelRecords(panel) {
    if (!panel.month) return records.filter(record => record.kind === panel.kind);
    return records.filter(record => monthKey(documentDate(record)) === panel.month);
  }
  function matching(panel) {
    const query = normalize(panel.query.value.trim());
    return panelRecords(panel).filter((record) =>
      (!query || normalize([record.title,record.summary,record.keywords,record.category,record.file_name].join(' ')).includes(query)) &&
      (!panel.category.value || record.category === panel.category.value));
  }
  function interactionSearch(value) {
    return normalize(value).replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function importedInteractions() {
    const data = records.find(record => record.id === INTERACTION_BULLETIN_ID)?.interaction_pairs;
    return Array.isArray(data) ? data : [];
  }
  function interactionLink(label, url) {
    if (typeof url !== 'string' || !url.startsWith('https://')) return null;
    const link = node('a','',label+' ↗');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function interactionCard(pair, position) {
    const card = node('details','library-interaction-card');
    const summary = node('summary','');
    const title = node('strong','library-interaction-name');
    title.append(node('small','',`#${position}`), document.createTextNode(` ${pair.drug1} + ${pair.drug2}`));
    const action = node('span','library-interaction-action');
    action.append(node('span','library-interaction-more','Xem chi tiết →'), node('span','library-interaction-less','Thu gọn ↑'));
    summary.append(title, node('span','library-interaction-level',pair.level), action);
    const details = node('dl','library-interaction-detail');
    for (const [label,value] of [['Hậu quả',pair.consequence],['Cơ chế',pair.mechanism],['Cách xử trí',pair.management]]) {
      details.append(node('dt','',label), node('dd','',value));
    }
    const sources = node('div','library-interaction-sources');
    const citation = interactionLink(`Quyết định 5948/QĐ-BYT · Bảng 3.1 · STT ${pair.stt}`,pair.sourceUrl);
    if (citation) sources.append(citation);
    for (const source of pair.additionalSources || []) {
      const link = interactionLink(source.label,source.url);
      if (link) sources.append(link);
    }
    card.append(summary, details, sources);
    return card;
  }
  function renderInteractions(panel) {
    const catalog = panel.catalog;
    catalog.count.textContent = '';
    if (loading) {
      catalog.grid.replaceChildren();
      catalog.count.textContent = 'Đang tải danh mục…';
      return;
    }
    if (loadError) {
      emptyState(catalog.grid,'Chưa tải được danh mục',loadError,refresh);
      return;
    }
    const data = importedInteractions();
    if (!data.length) {
      emptyState(catalog.grid,'Chưa có cặp tương tác');
      return;
    }
    const words = interactionSearch(panel.query.value).split(' ').filter(Boolean);
    const chosen = data.map((pair,index) => ({pair, position:index+1})).filter(({pair}) => {
      const text = interactionSearch([pair.drug1,pair.drug2,pair.consequence,pair.mechanism,pair.management,pair.level].join(' '));
      return words.every(word => text.includes(word));
    });
    catalog.count.textContent = chosen.length === data.length
      ? `${data.length} cặp tương tác thuốc`
      : `${chosen.length} / ${data.length} cặp tương tác thuốc`;
    if (!chosen.length) {
      emptyState(catalog.grid,'Không tìm thấy cặp tương tác','Thử tên hoạt chất hoặc từ khóa khác.');
      return;
    }
    catalog.grid.replaceChildren(...chosen.map(({pair,position}) => interactionCard(pair,position)));
  }
  function documentLink(record, label, className) {
    if (record.id === INTERACTION_BULLETIN_ID) {
      return button(label,className,() => {
        const panel = panels.get('bulletin');
        selectCategory(panel,INTERACTION_CATEGORY);
        panel.query.focus({preventScroll:true});
        $('ban-tin').scrollIntoView();
      });
    }
    const link = pdfLink(label,className);
    // Mở qua trang trung gian cùng origin: trang này tạo signed URL khi tab
    // đã được mở bởi thao tác người dùng. Không phụ thuộc vào việc batch
    // createSignedUrls hoàn tất trước lần chạm đầu tiên (đặc biệt trên mobile).
    if (record.id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(record.id)) {
      link.href = 'xem-pdf.html#' + encodeURIComponent(record.id);
      link.removeAttribute('aria-disabled');
    } else {
      applyPdfHref(link,'');
    }
    return link;
  }
  function renderItem(record) {
    const guideFile = record.kind === 'drug' ? GUIDE_BY_SIGNED_FILE.get(record.file_name) : '';
    const matchingGuides = guideFile ? records.filter(item => item.kind === 'guide' && item.file_name === guideFile) : [];
    const guide = matchingGuides.length === 1 ? matchingGuides[0] : null;
    const article = node('article','library-item');
    const copy = node('div','library-item-copy');
    copy.append(documentLink(record,record.title,'library-item-title'));
    const meta = node('div','library-item-meta');
    if (guide) {
      meta.append(node('time','','Ngày ký ban hành: '+formatDate(documentDate(record))));
    } else {
      meta.append(node('span','library-category',record.category),node('time','',formatDate(documentDate(record))),
        node('span','',(record.file_size/1024/1024).toLocaleString('vi-VN',{maximumFractionDigits:1})+' MB'));
    }
    if (record.author) meta.append(node('span','',record.author));
    copy.append(meta);
    if (guide) copy.append(node('span','library-paired-badge','Bản có chữ ký + Hướng dẫn sử dụng'));
    if (record.summary) copy.append(node('p','',record.summary));
    const actions = node('div','library-item-actions');
    const openLabel = record.id === INTERACTION_BULLETIN_ID ? 'Tra cứu' : guide ? 'Bản có chữ ký' : 'Xem PDF';
    actions.append(documentLink(record,openLabel,'btn btn-soft'));
    if (guide) actions.append(documentLink(guide,'Hướng dẫn sử dụng','btn btn-soft'));
    if (isAdmin()) {
      actions.append(button('Chỉnh sửa','btn btn-soft',() => openUpload(record.kind,record)));
      actions.append(button('Xóa','btn btn-danger-soft',(event) => removeRecord(record,event.currentTarget)));
    }
    article.append(node('span','library-file-icon','PDF'),copy,actions);
    return article;
  }
  function renderPanel(panel) {
    const catalog = panel.catalog;
    const showCatalog = Boolean(catalog && !panel.month && auth?.profile?.status === 'approved' && panel.category.value === INTERACTION_CATEGORY);
    if (catalog) {
      catalog.root.hidden = !showCatalog;
      catalog.heading.hidden = !showCatalog;
      panel.count.parentElement.hidden = showCatalog;
      panel.list.hidden = showCatalog;
      catalog.searchLabel.textContent = showCatalog ? 'Tìm theo tên thuốc, hậu quả, cơ chế hoặc cách xử trí' : 'Tìm kiếm tài liệu';
      panel.query.placeholder = showCatalog ? 'Nhập từ khóa…' : 'Nhập tên tài liệu, thuốc hoặc từ khóa…';
    }
    panel.root.setAttribute('aria-busy',String(loading));
    panel.refresh.disabled = loading;
    panel.pagination.hidden = true;
    if (showCatalog) {
      renderInteractions(panel);
      return;
    }
    if (loading) { panel.count.textContent = 'Đang tải…'; emptyState(panel.list,'Đang tải tài liệu…'); return; }
    if (loadError) { panel.count.textContent = ''; emptyState(panel.list,'Chưa tải được tài liệu',loadError,refresh); return; }
    if (!auth && !PUBLIC_CATEGORIES[panel.kind]) { panel.count.textContent = ''; emptyState(panel.list,'Đăng nhập để xem tài liệu'); return; }
    const entries = matching(panel);
    panel.page = Math.min(panel.page,Math.max(1,Math.ceil(entries.length/PAGE_SIZE)));
    panel.count.textContent = entries.length+' tài liệu'+(panel.month ? ' · Tháng '+panel.month.slice(5)+'/'+panel.month.slice(0,4) : '');
    panel.clearMonth.hidden = !panel.month;
    if (!entries.length) {
      const hasFilters = panel.query.value.trim() || panel.category.value || panel.month;
      emptyState(panel.list, hasFilters ? 'Không tìm thấy tài liệu' : 'Chưa có tài liệu',
        hasFilters ? 'Thử từ khóa hoặc bộ lọc khác.' : 'Tài liệu mới sẽ xuất hiện tại đây.');
      return;
    }
    panel.list.replaceChildren(...entries.slice((panel.page-1)*PAGE_SIZE,panel.page*PAGE_SIZE).map(renderItem));
    const pages = Math.ceil(entries.length/PAGE_SIZE);
    panel.pagination.hidden = pages <= 1;
    panel.label.textContent = `Trang ${panel.page} / ${pages}`;
    panel.previous.disabled = panel.page <= 1;
    panel.next.disabled = panel.page >= pages;
  }
  function selectCategory(panel, category) {
    if (panel.month) {
      panel.month = '';
      renderCategoryOptions(panel);
    } else if (panel.category.value === category) return;
    panel.category.value = category;
    applyCategory(panel);
  }
  function applyCategory(panel) {
    panel.page = 1;
    renderPanel(panel);
  }
  function newestFirst(entries) {
    return [...entries].sort((a,b) => new Date(b.created_at) - new Date(a.created_at) || b.id.localeCompare(a.id));
  }
  function renderSidebar() {
    const entries = newestFirst(records);
    const categories = $('library-bulletin-categories'), recent = $('library-bulletin-recent'), archives = $('library-bulletin-archives');
    categories.replaceChildren(); recent.replaceChildren(); archives.replaceChildren();
    if (loading || loadError) return;
    const counts = new Map();
    for (const record of records) {
      if (record.kind === 'bulletin') counts.set(record.category,(counts.get(record.category)||0)+1);
    }
    for (const category of [...new Set([...categoriesFor('bulletin'),...counts.keys()])]) {
      const item = node('li');
      const link = button('','library-filter-link',() => {
        const panel = panels.get('bulletin');
        selectCategory(panel,category);
        if (category === INTERACTION_CATEGORY) {
          panel.query.focus({preventScroll:true});
          $('ban-tin').scrollIntoView();
        }
      });
      const count = category === INTERACTION_CATEGORY ? importedInteractions().length : counts.get(category)||0;
      link.append(node('span','',category),node('span','',String(count)));
      item.append(link); categories.append(item);
    }
    for (const record of entries) {
      const item = node('li'); item.append(documentLink(record,record.title,'')); recent.append(item);
    }
    const months = new Map();
    for (const record of entries) {const key = monthKey(documentDate(record)); months.set(key,(months.get(key)||0)+1);}
    for (const [month,count] of [...months.entries()].sort((a,b) => b[0].localeCompare(a[0]))) {
      const item = node('li');
      item.append(button(`Tháng ${month.slice(5)}/${month.slice(0,4)} (${count})`,'',() => {
        const panel = panels.get('bulletin');
        panel.month = month;
        panel.category.value = '';
        panel.query.value = '';
        renderCategoryOptions(panel);
        applyCategory(panel);
      }));
      archives.append(item);
    }
    if (!entries.length) { recent.append(node('li','','Chưa có tài liệu.')); archives.append(node('li','','Chưa có tài liệu.')); }
  }
  const portalQuery = $('portal-query');
  const portalResults = $('portal-results');
  const portalUpdates = $('portal-updates');
  const internal = () => !document.documentElement.classList.contains('vpmed-auth-checking');
  const publicRecord = record => PUBLIC_CATEGORIES[record.kind]?.includes(record.category);
  let stockRequest, alertRequest, alerts, stockError = false, alertError = false;

  function portalFeed() {
    portalUpdates.replaceChildren();
    if (!internal()) {
      const recent = newestFirst(records.filter(record => record.kind === 'bulletin' && publicRecord(record)));
      for (const record of recent) {
        const link = documentLink(record,record.title,'');
        link.prepend(node('time','',formatDate(documentDate(record))));
        portalUpdates.append(link);
      }
      if (!recent.length) portalUpdates.append(node('p','',loadError || (loading ? 'Đang tải bản tin…' : 'Chưa có bản tin.')));
      return;
    }
    if (!alerts) {
      portalUpdates.append(node('p','',alertError ? 'Chưa tải được cảnh báo dược.' : 'Đang tải cảnh báo…'));
      if (!alertRequest) {
        alertRequest = fetch('assets/pharmacovigilance_auto.json').then(response => {
          if (!response.ok) throw Error();
          return response.json();
        }).then(data => {
          if (!Array.isArray(data?.alerts)) throw Error();
          return data;
        }).catch(() => new Promise((resolve,reject) => {
          const script = document.createElement('script');
          script.src = new URL('assets/pharmacovigilance_auto_data.js',document.baseURI).href;
          script.onload = () => {
            script.remove();
            const data = window.VPMED_PHARMACOVIGILANCE_AUTO_DATA;
            if (Array.isArray(data?.alerts)) resolve(data);
            else reject(new Error('Thiếu danh sách cảnh báo'));
          };
          script.onerror = () => {script.remove();reject(new Error('Chưa tải được dữ liệu dự phòng'));};
          document.head.append(script);
        })).then(data => {
          const dateKey = item => String(item.date).split('/').reverse().join('');
          alerts = data.alerts.slice().sort((a,b) => dateKey(b).localeCompare(dateKey(a)));
        }).catch(() => {alertError = true;}).then(portalFeed);
      }
      if (alertError) portalUpdates.append(button('Thử lại','',() => {alertRequest=null;alertError=false;portalFeed();}));
      return;
    }
    for (const item of alerts) {
      const source = [item.source_url,item.url].find(url => /^https?:\/\//i.test(url));
      const link = source ? node('a','',item.title) : node('div','portal-feed-entry',item.title);
      if (source) {
        link.href = source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      link.prepend(node('time','',item.date));
      portalUpdates.append(link);
    }
    if (!alerts.length) portalUpdates.append(node('p','','Chưa có cảnh báo.'));
  }

  async function openMedicine(medicine) {
    await window.VPMED_PLATFORM.openFeature('icd10-bhyt');
    if (!$('view-icd10-bhyt').classList.contains('active')) return;
    document.querySelector('[data-icd-panel="icd-stock"]').click();
    $('icdMedCat').value = '';
    $('icdMedRoute').value = '';
    $('icdMedQ').value = medicine.code || medicine.name;
    $('icdMedQ').dispatchEvent(new Event('input'));
    $('icdMedQ').focus();
  }

  function portalSearch() {
    const words = normalize(portalQuery.value.trim()).split(/\s+/).filter(Boolean);
    portalResults.replaceChildren();
    portalResults.hidden = !words.length;
    if (!words.length) return;
    const matches = text => words.every(word => normalize(text).includes(word));
    function group(title,items,makeLink) {
      if (!items.length) return;
      portalResults.append(node('h3','',title));
      for (const item of items.slice(0,12)) portalResults.append(makeLink(item));
      if (items.length > 12) portalResults.append(node('p','',`Hiển thị 12/${items.length} kết quả. Nhập thêm từ khóa để thu hẹp.`));
    }
    if (internal()) {
      const tools = new Map();
      for (const card of document.querySelectorAll('#home-tool-grid [data-open],.portal-shortcuts button')) {
        if (card.disabled) continue;
        const name = card.querySelector('strong,b')?.textContent || card.textContent;
        if (matches(card.textContent)) tools.set(card.dataset.open || card.dataset.view,name);
      }
      group('Công cụ',[...tools],([key,name]) => {
        const link = node('button','',name);
        link.type='button';link.dataset.open=key;
        return link;
      });
      const stock = window.VPMED_INPATIENT_MEDICINES_20260707;
      if (!stock && !stockRequest) {
        stockRequest = import('./inpatient_medicines_20260707.js?v=20261118-stock-ids').catch(() => {stockError=true;}).then(portalSearch);
      }
      group('Thuốc nội trú',(stock || []).filter(m => matches([m.name,m.active,m.code,m.strength].join(' '))),
        m => button([m.name,m.strength,m.active].filter(Boolean).join(' · '),'',() => openMedicine(m)));
      if (!stock) portalResults.append(node('p','',stockError ? 'Chưa tải được danh mục thuốc.' : 'Đang tìm thuốc…'));
    }
    const sections = [['Hướng dẫn sử dụng','#huong-dan-su-dung'],['Bản tin Dược','#ban-tin']];
    group('Chuyên mục',sections.filter(([name]) => matches(name)),([name,href]) => {
      const link = node('a','',name);
      link.href = href;
      if (internal()) {
        link.dataset.view = href === '#ban-tin' ? 'home' : 'huong-dan-su-dung';
        if (href === '#ban-tin') link.dataset.scrollTarget = 'ban-tin';
      }
      return link;
    });
    group('Tài liệu và bản tin',records.filter(r => (internal() && auth || publicRecord(r)) && matches([r.title,r.summary,r.category,r.keywords].join(' '))),
      r => documentLink(r,r.title,''));
    if (loading || loadError) portalResults.append(node('p','',loadError || 'Đang tìm tài liệu…'));
    if (!portalResults.childElementCount) portalResults.append(node('p','','Không tìm thấy kết quả.'));
  }
  function updatePortal() {
    const interactionShortcut = document.querySelector('.portal-shortcuts [data-view="interactions"]');
    interactionShortcut.disabled = Boolean(window.VPMED_AUTH_OFFLINE && !auth);
    interactionShortcut.querySelector('small').textContent = interactionShortcut.disabled ? 'Cần kết nối mạng' : 'Danh mục tương tác';
    portalQuery.placeholder = internal() ? 'Tìm thuốc, công cụ hoặc tài liệu…' : 'Tìm tài liệu, bản tin…';
    portalFeed();
    portalSearch();
  }
  portalQuery.addEventListener('input',portalSearch);
  portalQuery.addEventListener('keydown',event => {
    if (event.key === 'Escape') {portalQuery.value='';portalSearch();}
  });

  function renderCategoryOptions(panel) {
    const current = panel.category.value;
    const defaults = panel.month ? [] : categoriesFor(panel.kind);
    const options = [...new Set([...defaults,...panelRecords(panel).map(record => record.category)])];
    panel.category.replaceChildren(new Option('Tất cả chuyên mục',''),...options.map(value => new Option(value,value)));
    panel.category.value = options.includes(current) ? current : '';
  }
  function renderAll() {
    updatePortal();
    for (const panel of panels.values()) {
      renderCategoryOptions(panel);
      renderPanel(panel);
    }
    for (const kind of ['drug','guide']) {
      const count = document.querySelector(`[data-library-count="${kind}"]`);
      if (count) count.textContent = !auth && !PUBLIC_CATEGORIES[kind] ? 'Đăng nhập để xem' : loading ? 'Đang tải…' : loadError ? 'Chưa tải được số liệu' : records.filter(r=>r.kind===kind).length+' tài liệu';
    }
    renderSidebar(); updateAdminControls();
  }
  function openUpload(kind,record = null) {
    if (!isAdmin() || !KINDS[kind]) return;
    releasePreviewUrl();
    uploadKind = kind; editingRecord = record; fileSequence++; uploadForm.reset(); formStatus.textContent = '';
    updatePreviewLink();
    $('library-upload-title').textContent = record ? 'Chỉnh sửa · '+KINDS[kind].title : kind === 'bulletin' ? 'Tải PDF bản tin' : 'Thêm PDF · '+KINDS[kind].title;
    $('library-upload-category').replaceChildren(...[...new Set([...KINDS[kind].categories,...(record?[record.category]:[])])].map(value => new Option(value,value)));
    fileInput.required = !record;
    $('library-file-label').textContent = record ? 'Thay PDF (không bắt buộc)' : 'Tệp PDF';
    $('library-upload-submit').textContent = record ? 'Lưu thay đổi' : 'Đăng tài liệu';
    if(record) {
      $('library-upload-name').value=record.title;
      $('library-upload-summary').value=record.summary||'';
      $('library-upload-category').value=record.category;
    }
    uploadDialog.showModal();
  }
  async function validatePdf(file) {
    if (!file || !/\.pdf$/i.test(file.name)) throw new Error('Vui lòng chọn tệp PDF.');
    if (!file.size || file.size > MAX_BYTES) throw new Error('Tệp PDF phải lớn hơn 0 và không quá 20 MB.');
    const header = new TextDecoder().decode(await file.slice(0,5).arrayBuffer());
    if (header !== '%PDF-') throw new Error('Nội dung tệp không phải PDF hợp lệ.');
  }
  fileInput.addEventListener('change',async () => {
    const sequence = ++fileSequence, file = fileInput.files[0];
    releasePreviewUrl();
    updatePreviewLink();
    formStatus.textContent = '';
    if (!file) return;
    try {
      await validatePdf(file);
      if (sequence !== fileSequence) return;
      previewUrl = URL.createObjectURL(file.slice(0,file.size,'application/pdf'));
      updatePreviewLink();
      if (!$('library-upload-name').value.trim()) $('library-upload-name').value = file.name.replace(/\.pdf$/i,'').slice(0,240);
    } catch(error) {if (sequence === fileSequence) {fileInput.value=''; formStatus.textContent=error.message;}}
  });
  function setUploadBusy(value) {
    uploadBusy = value;
    uploadDialog.querySelectorAll('input,select,textarea,button').forEach(element => {element.disabled=value;});
    updatePreviewLink();
    $('library-upload-submit').textContent = value ? 'Đang lưu…' : editingRecord ? 'Lưu thay đổi' : 'Đăng tài liệu';
  }
  uploadForm.addEventListener('submit',async (event) => {
    event.preventDefault();
    if (uploadBusy || !isAdmin() || !uploadForm.reportValidity()) return;
    const file = fileInput.files[0], title = $('library-upload-name').value.trim(), record = editingRecord;
    if (!title) {formStatus.textContent='Vui lòng nhập tiêu đề.'; return;}
    let uploadedPath = '', saved = false;
    setUploadBusy(true); formStatus.textContent = '';
    try {
      const values={title,summary:$('library-upload-summary').value.trim(),category:$('library-upload-category').value};
      if(file || !record) {
        await validatePdf(file);
        const path=`${uploadKind}/${crypto.randomUUID()}.pdf`;
        const result=await auth.client.storage.from(BUCKET).upload(path,file,{contentType:'application/pdf',cacheControl:'3600',upsert:false});
        if(result.error)throw result.error;
        uploadedPath=path;
        Object.assign(values,{file_name:file.name.slice(0,255),file_size:file.size,storage_path:path});
      }
      let result;
      if(record) {
        result=await auth.client.from(TABLE).update(values).eq('id',record.id).eq('revision',record.revision).select('id');
        if(result.error)throw result.error;
        if(!result.data?.length)throw {code:'CONFLICT'};
      } else {
        result=await auth.client.from(TABLE).insert({...values,id:crypto.randomUUID(),kind:uploadKind,created_by:auth.user.id});
        if(result.error)throw result.error;
      }
      saved = true;
      uploadDialog.close();
      const panel = panels.get(uploadKind); panel.page=1; panel.query.value=''; panel.category.value=''; panel.month='';
      await refresh();
      let oldFileCleanupError=false;
      if(record && uploadedPath) {
        try {const cleanup=await auth.client.storage.from(BUCKET).remove([record.storage_path]);oldFileCleanupError=!!cleanup.error;}
        catch(error) {oldFileCleanupError=true;}
      }
      window.VPMED_PLATFORM?.toast(oldFileCleanupError ? 'Đã cập nhật tài liệu. Cần kiểm tra lại tệp PDF cũ trong kho.' : record ? 'Đã cập nhật tài liệu.' : 'Đã đăng tài liệu.',{tone:oldFileCleanupError?'warning':'info'});
    } catch(error) {
      let cleanupFailed = false;
      if (uploadedPath && !saved) {
        try {const cleanup=await auth.client.storage.from(BUCKET).remove([uploadedPath]); cleanupFailed=!!cleanup.error;}
        catch(cleanupError) {cleanupFailed=true;}
      }
      formStatus.textContent = error instanceof Error && /^Vui lòng|^Tệp PDF|^Nội dung tệp/.test(error.message) ? error.message : errorMessage(error);
      if (cleanupFailed) formStatus.textContent+=' Tệp đã tải lên nhưng chưa đăng được; vui lòng báo quản trị viên kiểm tra tệp lưu trữ.';
    } finally {setUploadBusy(false);}
  });
  uploadDialog.addEventListener('cancel',(event) => {if(uploadBusy) event.preventDefault();});
  uploadDialog.addEventListener('close',() => {
    releasePreviewUrl();
    editingRecord=null; fileSequence++; uploadForm.reset();
    updatePreviewLink();
  });
  async function removeRecord(record,trigger) {
    if (!isAdmin() || !window.confirm(`Xóa tài liệu “${record.title}”?`)) return;
    trigger.disabled = true;
    try {
      const result = await auth.client.from(TABLE).delete().eq('id',record.id).select('id');
      if (result.error) throw result.error;
      if (!result.data?.length) throw {code:'42501'};
      let cleanupError;
      try {const cleanup=await auth.client.storage.from(BUCKET).remove([record.storage_path]); cleanupError=cleanup.error;}
      catch(error) {cleanupError=error;}
      await refresh();
      window.VPMED_PLATFORM?.toast(cleanupError ? 'Đã gỡ tài liệu. Tệp lưu trữ cần được quản trị viên kiểm tra lại.' : 'Đã xóa tài liệu.',{tone:cleanupError?'warning':'info'});
    } catch(error) {window.VPMED_PLATFORM?.toast(errorMessage(error),{tone:'error'}); trigger.disabled=false;}
  }
  function initPanels() {
    document.querySelectorAll('[data-documents-kind]').forEach(root => {
      const part=(name)=>root.querySelector(`[data-library-${name}]`);
      const panel={root,kind:root.dataset.documentsKind,page:1,month:'',query:part('query'),category:part('category'),
        list:part('list'),count:part('result-count'),refresh:part('refresh'),pagination:part('pagination'),
        previous:part('previous'),next:part('next'),label:part('page-label'),clearMonth:part('clear-month')};
      if (panel.kind === 'bulletin') {
        panel.catalog = {
          root:part('interactions'),heading:part('interaction-heading'),searchLabel:part('search-label'),
          count:part('interaction-count'),grid:part('interaction-grid')
        };
        $('ban-tin').addEventListener('vpmed-show-bulletin-interactions',()=>selectCategory(panel,INTERACTION_CATEGORY));
      }
      panels.set(panel.kind,panel);
      panel.query.addEventListener('input',()=>applyCategory(panel));
      panel.category.addEventListener('change',()=>applyCategory(panel));
      panel.refresh.addEventListener('click',refresh);
      panel.clearMonth.addEventListener('click',() => {
        panel.month = '';
        renderCategoryOptions(panel);
        applyCategory(panel);
      });
      panel.previous.addEventListener('click',()=>{panel.page--;renderPanel(panel);});
      panel.next.addEventListener('click',()=>{panel.page++;renderPanel(panel);});
    });
  }
  initPanels();
  document.querySelectorAll('[data-library-upload]').forEach(element => element.addEventListener('click',()=>openUpload(element.dataset.libraryUpload)));
  document.querySelectorAll('[data-library-close]').forEach(element => element.addEventListener('click',()=> {
    const dialog=element.closest('dialog'); if (!uploadBusy) dialog.close();
  }));
  function applyAuth(detail) {clearSignedPdfs();auth=detail;updateAdminControls();refresh();}
  window.addEventListener('vpmed-auth-ready',event=>applyAuth(event.detail));
  window.addEventListener('vpmed-content-permissions-changed',event=>{
    clearSignedPdfs();auth=event.detail;renderAll();if(!isAdmin() && uploadDialog.open && !uploadBusy)uploadDialog.close();
  });
  window.addEventListener('vpmed-auth-offline',()=>{
    clearSignedPdfs();auth=null; records=[]; recordSnapshot=''; loadSequence++; refreshing=false; loading=false; loadError='Cần kết nối mạng để xem kho tài liệu.';renderAll();
  });
  window.addEventListener('online',refresh);
  function updateVisibleLibrary() {
    if (document.hidden) return;
    schedulePdfLinks();
    if (navigator.onLine) refresh({background:true});
  }
  document.addEventListener('visibilitychange',updateVisibleLibrary);
  window.setInterval(updateVisibleLibrary,REFRESH_INTERVAL_MS);
  if(window.VPMED_AUTH) applyAuth(window.VPMED_AUTH); else refresh();
})();
