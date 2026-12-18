'use strict';

/* ---------- Estado e utilidades ---------- */
const $ = (s, el = document) => el.querySelector(s);
const state = { livros: [], pegos: [], emprestimos: [], current: null };
/* Livros que pegamos emprestado de outra pessoa: coluna pego_por = "Marina" ou "Marina; devolvido AAAA-MM-DD".
   Ficam em state.pegos, fora do catálogo, das contagens, dos autores e das editoras. */
const isPego = b => !!String(b?.pego_por || '').trim();
const pegoQuem = b => String(b.pego_por || '').split(';')[0].trim();
const pegoDevolvido = b => (String(b.pego_por || '').match(/devolvido\s+(\d{4}-\d{2}-\d{2})/) || [])[1] || '';
function splitPegos() {
  const all = [...state.livros, ...(state.pegos || [])];
  state.livros = all.filter(b => !isPego(b)); state.pegos = all.filter(isPego);
}
const findBook = isbn => state.livros.find(b => b.isbn === isbn) || state.pegos.find(b => b.isbn === isbn);
function putBook(saved) {
  state.livros = state.livros.filter(b => b.isbn !== saved.isbn);
  state.pegos = state.pegos.filter(b => b.isbn !== saved.isbn);
  (isPego(saved) ? state.pegos : state.livros).push(saved);
}
// Endereço do App da Web (Apps Script). Não é segredo: sem chave ou senha a planilha não responde.
const URL_PADRAO = 'https://script.google.com/macros/s/AKfycbwldr5Gac90KC39GXw0NU-Yka6u0TMzHoShFmHYCkbx9F5mYukzUadKpjaMaFNQ0hBz/exec';
const cfg = () => { const c = JSON.parse(localStorage.getItem('livros.cfg') || '{}'); if (!c.url && URL_PADRAO) c.url = URL_PADRAO; return c; };
const setCfg = o => localStorage.setItem('livros.cfg', JSON.stringify({ ...cfg(), ...o }));
const ready = () => !!(cfg().url && cfg().token);
const isSession = () => /^s\./.test(cfg().token || '');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); // data local
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? d.split('-').reverse().join('/') : '';
const PLACEHOLDER = 'icon.svg';

function toast(msg, ms = 2500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------- ISBN ---------- */
function normalizeIsbn(raw) {
  const s = String(raw || '').toUpperCase().replace(/[^0-9X]/g, '');
  if (s.length === 13 && /^\d{13}$/.test(s) && isbn13Ok(s)) return s;
  if (s.length === 10 && /^\d{9}[\dX]$/.test(s) && isbn10Ok(s)) {
    const core = '978' + s.slice(0, 9);
    return core + isbn13Check(core);
  }
  return null;
}
function isbn13Check(d12) {
  const sum = [...d12].reduce((a, c, i) => a + +c * (i % 2 ? 3 : 1), 0);
  return String((10 - sum % 10) % 10);
}
const isbn13Ok = s => isbn13Check(s.slice(0, 12)) === s[12];
function isbn10Ok(s) {
  const sum = [...s].reduce((a, c, i) => a + (c === 'X' ? 10 : +c) * (10 - i), 0);
  return sum % 11 === 0;
}

/* ---------- Backend (Apps Script) ---------- */
async function api(action, payload = {}) {
  const { url, token } = cfg();
  if (!url || !token) { openConfig(); throw new Error('Entre com seu email e senha (⚙️)'); }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // evita preflight CORS
    body: JSON.stringify({ token, action, ...payload })
  });
  const json = await res.json();
  if (!json.ok && /^Sessão encerrada/.test(json.error || '') && isSession()) { setCfg({ token: '' }); openConfig(); }
  if (!json.ok) throw new Error(json.error || 'Erro na planilha');
  return json.data;
}

async function loadAll() {
  const cached = localStorage.getItem('livros.cache');
  if (cached) { Object.assign(state, JSON.parse(cached)); state.pegos = []; splitPegos(); }
  render();
  if (!ready()) return;
  try {
    const data = await api('list');
    state.livros = data.livros; state.pegos = []; state.emprestimos = data.emprestimos;
    if (data.livros.length) serverHasPego = 'pego_por' in data.livros[0];
    splitPegos();
    if (data.livros.length) { serverHasObra = 'obra' in data.livros[0] && 'exemplares' in data.livros[0]; serverHasCdd = 'cdd' in data.livros[0]; serverHasBox = 'box' in data.livros[0]; }
    if (data.usuario && data.usuario !== cfg().nome) setCfg({ nome: data.usuario });
    if ('email' in data) setCfg({ email: data.email || '' });
    serverUser = data.usuario || '';
    showWho();
    syncImages(data.imagens);
    if (data.livros.length && !('leituras' in data.livros[0]))
      toast('⚠️ Atualize o script da planilha para salvar dono, gênero e leituras.', 6000);
    persist();
    render();
  } catch (e) { toast('⚠️ ' + e.message); }
}

/* ---------- Busca de dados do livro ---------- */
async function getJson(url) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 10000);
  try { const r = await fetch(url, { signal: ctrl.signal }); return r.ok ? await r.json() : null; }
  catch { return null; } finally { clearTimeout(t); }
}

async function fromBrasilApi(isbn) {
  const d = await getJson(`https://brasilapi.com.br/api/isbn/v1/${isbn}`);
  if (!d || !d.title) return null;
  return {
    titulo: d.title, subtitulo: d.subtitle, autores: (d.authors || []).join('; '),
    editora: d.publisher, ano: d.year, paginas: d.page_count,
    assuntos: (d.subjects || []).join('; '), sinopse: d.synopsis, capa: d.cover_url,
    fonte: 'BrasilAPI/' + (d.provider || '')
  };
}

async function fromGoogle(isbn) {
  const d = await getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
  const v = d?.items?.[0]?.volumeInfo; if (!v) return null;
  const img = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail;
  return {
    titulo: v.title, subtitulo: v.subtitle, autores: (v.authors || []).join('; '),
    editora: v.publisher, ano: (v.publishedDate || '').slice(0, 4), paginas: v.pageCount,
    assuntos: (v.categories || []).join('; '), sinopse: v.description,
    capa: img ? img.replace('http://', 'https://').replace('&edge=curl', '') : '',
    fonte: 'Google Books'
  };
}

async function fromOpenLibrary(isbn) {
  const d = await getJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
  const v = d?.[`ISBN:${isbn}`]; if (!v) return null;
  return {
    titulo: v.title, subtitulo: v.subtitle, autores: (v.authors || []).map(a => a.name).join('; '),
    editora: (v.publishers || []).map(p => p.name).join('; '),
    ano: (v.publish_date || '').match(/\d{4}/)?.[0], paginas: v.number_of_pages,
    assuntos: (v.subjects || []).slice(0, 5).map(s => s.name).join('; '),
    capa: v.cover?.large || v.cover?.medium || '', fonte: 'Open Library'
  };
}

function imageExists(url) {
  return new Promise(res => {
    if (!url) return res(false);
    const i = new Image();
    i.onload = () => res(i.naturalWidth > 10); i.onerror = () => res(false); i.src = url;
  });
}

function isbn10From13(i13) {
  if (!/^978\d{10}$/.test(i13)) return null;
  const core = i13.slice(3, 12);
  const sum = [...core].reduce((a, c, i) => a + +c * (10 - i), 0);
  const chk = (11 - sum % 11) % 11;
  return core + (chk === 10 ? 'X' : String(chk));
}
const amazonCover = i13 => { const i10 = isbn10From13(i13); return i10 ? `https://m.media-amazon.com/images/P/${i10}.01._SCLZZZZZZZ_.jpg` : null; };
const firstAuthor = a => (a || '').split(/[;,]/)[0].trim();

// Junta capas de várias fontes e devolve só as que carregam de verdade.
async function findCovers(book, extra = []) {
  const isbn = book.isbn;
  const cand = [book.capa, ...extra];
  if (hasIsbn(book)) cand.push(`https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`, amazonCover(isbn));
  if (book.titulo) {
    const q = encodeURIComponent(`${book.titulo} ${firstAuthor(book.autores)}`.trim());
    const [ol, gb] = await Promise.all([
      getJson(`https://openlibrary.org/search.json?q=${q}&fields=title,cover_i,isbn&limit=6`),
      getJson(`https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=6`)
    ]);
    for (const d of ol?.docs || []) {
      if (d.cover_i) cand.push(`https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`);
      for (const i of (d.isbn || []).filter(x => x.length === 13).slice(0, 3)) cand.push(amazonCover(i));
    }
    for (const it of gb?.items || []) {
      const img = it.volumeInfo?.imageLinks?.thumbnail;
      if (img) cand.push(img.replace('http://', 'https://').replace('&edge=curl', ''));
    }
  }
  const uniq = [...new Set(cand.filter(Boolean))].slice(0, 16);
  const ok = await Promise.all(uniq.map(imageExists));
  return uniq.filter((_, i) => ok[i]);
}

function showCoverOptions(covers) {
  const box = $('#cover-options');
  box.innerHTML = covers.length > 1
    ? '<p class="muted">Outras capas encontradas (toque para escolher):</p>' +
      covers.map(u => `<img src="${esc(u)}" data-url="${esc(u)}" alt="">`).join('')
    : '';
}

async function searchCovers() {
  const f = $('#form-book');
  const book = { isbn: f.elements.isbn.value, titulo: f.elements.titulo.value, autores: f.elements.autores.value, capa: f.elements.capa.value };
  $('#lookup-status').textContent = 'Procurando capa em várias fontes…';
  const covers = await findCovers(book);
  showCoverOptions(covers.length === 1 && covers[0] !== book.capa ? [book.capa, ...covers].filter(Boolean) : covers);
  if (!book.capa && covers[0]) { f.elements.capa.value = covers[0]; $('#cover-preview').src = covers[0]; }
  $('#lookup-status').textContent = covers.length
    ? `${covers.length} capa(s) encontrada(s).` + (covers.length > 1 ? ' Escolha abaixo e salve.' : ' Confira e salve.')
    : 'Nenhuma fonte tem a capa deste livro. Use "Fotografar capa".';
}

let serverDiag = '';
async function fromServer(isbn) {
  if (!ready()) { serverDiag = 'script não configurado (⚙️)'; return []; }
  try {
    const r = await api('lookup', { isbn });
    const f = r.fontes || [];
    serverDiag = r.erro ? 'erro no script: ' + r.erro
      : f.length ? 'ok: ' + f.map(x => x.fonte).join(', ')
      : 'nenhuma fonte respondeu com dados' + (r.diag ? ' (' + r.diag.join(', ') + ')' : '');
    return f;
  } catch (e) {
    serverDiag = /desconhecida/i.test(e.message)
      ? 'o script da planilha ainda é a versão antiga, atualize e implante uma Nova versão'
      : 'erro: ' + e.message;
    return [];
  }
}
async function fromOpenLibrarySearch(isbn) {
  const d = await getJson(`https://openlibrary.org/search.json?isbn=${isbn}&fields=title,subtitle,author_name,publisher,first_publish_year,number_of_pages_median,subject,cover_i&limit=1`);
  const v = d?.docs?.[0]; if (!v) return null;
  return { titulo: v.title, subtitulo: v.subtitle, autores: (v.author_name || []).join('; '),
    editora: (v.publisher || [])[0], ano: v.first_publish_year, paginas: v.number_of_pages_median,
    assuntos: (v.subject || []).slice(0, 5).join('; '),
    capa: v.cover_i ? `https://covers.openlibrary.org/b/id/${v.cover_i}-L.jpg` : '', fonte: 'Open Library' };
}

async function lookup(isbn) {
  const status = $('#lookup-status');
  status.textContent = 'Consultando CBL, livrarias brasileiras, Google Books e Open Library…';
  const [server, brasil, ol, ols, gb] = await Promise.all([
    fromServer(isbn), fromBrasilApi(isbn), fromOpenLibrary(isbn), fromOpenLibrarySearch(isbn), fromGoogle(isbn)]);
  // Ordem de preferência: fontes brasileiras primeiro.
  const sources = [brasil, ...server, gb, ol, ols].filter(x => x && x.titulo);
  const book = { isbn };
  const used = [];
  for (const src of sources) {
    let usedThis = false;
    for (const [k, v] of Object.entries(src)) {
      if (k === 'fonte' || k === 'capa' || v == null || v === '') continue;
      if (!book[k]) { book[k] = String(v); usedThis = true; }
    }
    if (usedThis && src.fonte && !used.includes(src.fonte)) used.push(src.fonte);
  }
  book.fonte = used.join(' + ');
  const sin = bestSynopsis(sources);
  if (sin) book.sinopse = sin.texto;
  book.assuntos = cleanSubjects(sources) || '';
  book.genero = guessGenre(book, sources);
  status.textContent = 'Procurando capa…';
  const covers = await findCovers(book, sources.map(s => s.capa));
  book.capa = covers[0] || '';
  book._covers = covers;
  const diag = `Livrarias (script): ${serverDiag}. BrasilAPI: ${brasil ? 'ok' : 'sem dados'}. ` +
    `Open Library: ${ol || ols ? 'ok' : 'sem dados'}. Google Books: ${gb ? 'ok' : 'sem dados'}.`;
  status.textContent = book.titulo
    ? `Encontrado (${book.fonte}). Confira e salve.`
    : 'Não encontrei este ISBN. Preencha os dados à mão. ' + diag;
  console.log('[livros]', diag);
  return book;
}

/* ---------- Sinopse, assuntos e gênero (sem IA) ---------- */
const EN_WORDS = /\b(the|and|with|his|her|when|this|that|from|which|novel)\b/g;
const EN_SUBJ = /\b(the|and|of|in|fiction|general|literature|stories|people|life|novel|women|men|social)\b/;
const isPt = t => (norm(t).match(/\b(que|nao|uma|para|com|seu|sua|mais|como|pelo|pela|quando|tambem|sao|e)\b/g) || []).length >
  (String(t).toLowerCase().match(EN_WORDS) || []).length * 1.5;
const JUNK = /(frete|parcel|compre|r\$\s*\d|em at[eé] \d+x|adicionar ao carrinho|isbn[:\s]|dimens[oõ]es|peso:|c[oó]digo de barras)/i;
function cleanText(t) {
  return String(t || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
function synopsisCandidates(sources) {
  const out = [];
  for (const s of sources) {
    const t = cleanText(s.sinopse);
    if (t.length < 80) continue;
    const dup = out.find(o => norm(o.texto).slice(0, 80) === norm(t).slice(0, 80));
    if (!dup) out.push({ fonte: s.fonte || '', texto: t });
    else if (t.length > dup.texto.length) dup.texto = t; // a mesma sinopse, mais completa
  }
  return out;
}
// Fontes em ordem de confiança (livrarias e CBL primeiro). Fica com a primeira sinopse
// em português, completa e sem lixo de loja. Se duas fontes trazem a mesma sinopse e uma
// veio cortada, fica com a versão mais longa.
function bestSynopsis(sources) {
  const c = synopsisCandidates(sources).filter(x => !JUNK.test(x.texto.slice(0, 400)));
  const pt = c.filter(x => isPt(x.texto));
  const pool = pt.length ? pt : c;
  const best = pool.find(x => x.texto.length >= 200) || pool.sort((a, b) => b.texto.length - a.texto.length)[0];
  return best || null;
}
// Categorias em inglês do Google Books/Open Library -> português
const SUBJ_PT = [[/science fiction/, 'Ficção científica'], [/dystop/, 'Distopia'], [/fantasy/, 'Fantasia'],
  [/thriller|suspense/, 'Suspense'], [/mystery|detective/, 'Mistério'], [/crime/, 'Crime'], [/horror/, 'Terror'],
  [/romance|love stor/, 'Romance'], [/historical/, 'Ficção histórica'], [/biography|autobiography|memoir/, 'Biografia'],
  [/history/, 'História'], [/poetry/, 'Poesia'], [/short stories/, 'Contos'], [/philosophy/, 'Filosofia'],
  [/psychology/, 'Psicologia'], [/self-help/, 'Autoajuda'], [/business|economics/, 'Negócios'], [/religion|spiritual/, 'Religião'],
  [/comics|graphic novel|manga/, 'Quadrinhos'], [/cooking/, 'Culinária'], [/juvenile|young adult/, 'Juvenil'],
  [/humor/, 'Humor'], [/politic/, 'Política'], [/science/, 'Ciência'], [/war/, 'Guerra'], [/family/, 'Família'],
  [/coming of age/, 'Amadurecimento'], [/travel/, 'Viagem']];
const GENERIC = /^(fic[cç][aã]o( e literatura)?|fiction( general)?|general|geral|literatura( (nacional|brasileira|estrangeira|internacional|portuguesa|geral))?|literary( fiction|collections)?|livros?|outros|diversos|nacional|estrangeira|romances?( brasileiros?| estrangeiros?)?|literary criticism|language arts.*|brazilian (fiction|literature)|ficcao brasileira|fiction in portuguese|accessible book|protected daisy|in library|large type books)$/;
function cleanSubjects(sources) {
  const seen = new Set(), out = [];
  for (const s of sources) for (let a of String(s.assuntos || '').split(/[;\/]|\s--\s|,\s(?=[A-Z])/)) {
    a = a.replace(/\(.*?\)/g, '').trim(); if (!a || a.length > 40) continue;
    const n = norm(a), en = /^(Google Books|Open Library)/.test(s.fonte || '') || EN_SUBJ.test(n);
    if (en) { const m = SUBJ_PT.find(([re]) => re.test(n)); if (m) a = m[1]; else if (!/[ãõçáéíóúâê]/i.test(a)) continue; }
    const k = norm(a); if (GENERIC.test(k) || seen.has(k)) continue;
    seen.add(k); out.push(titleCase(a));
  }
  return out.slice(0, 6).join('; ');
}
// Conceitos de gênero: [nome, padrão no texto do livro, padrão para reconhecer um gênero já existente]
const GENRES = [
  ['Ficção científica', /ficcao cientifica|science fiction|sci-fi|espacial|alienigen|robos?\b/, /cientific|sci-fi/],
  ['Distopia', /distopi|dystop|regime totalitario/, /distopi/],
  ['Fantasia', /fantasia|fantasy|magi[ac]|dragoe?s|feiticeir|bruxa/, /fantasia/],
  ['Terror', /terror|horror|assombra|sobrenatural/, /terror|horror/],
  ['Romance policial', /policial|detetive|detective|investigador|assassinato|crime|mystery|misterio/, /policial|misterio|crime|detetive/],
  ['Suspense', /suspense|thriller/, /suspense|thriller/],
  ['Ficção histórica', /historical fiction|ficcao historica|romance historico/, /historic/],
  ['Biografia', /biografi|biography|memoir|memorias|autobiografi/, /biograf|memor/],
  ['Poesia', /poesia|poetry|poemas|poeta/, /poesi|poema/],
  ['Contos', /\bcontos\b|short stories|cronicas/, /conto|cronica/],
  ['Quadrinhos', /quadrinhos|comics|graphic novel|manga|hq\b/, /quadrinh|hq|manga|graphic/],
  ['Autoajuda', /autoajuda|self-help|desenvolvimento pessoal/, /autoajuda|desenvolvimento pessoal/],
  ['Negócios', /negocios|business|empreendedor|lideranca|gestao|economia/, /negocio|empreend|gestao|economia/],
  ['Filosofia', /filosofi|philosophy/, /filosof/],
  ['Psicologia', /psicologi|psychology|psicanalise/, /psicolog|psican/],
  ['Religião e espiritualidade', /religi|espiritual|biblia|teologi/, /religi|espiritual|teolog/],
  ['História', /\bhistory\b|historia do brasil|historia mundial|segunda guerra|world war/, /^historia/],
  ['Infantojuvenil', /infantojuvenil|infanto-juvenil|juvenile|young adult|infantil/, /infant|juvenil|young/],
  ['Culinária', /culinaria|cooking|receitas/, /culinar|receita/],
  ['Humor', /\bhumor\b|comedia/, /humor|comedia/],
  ['Romance', /\bromance\b|love story|apaixon|amor proibido/, /^romance$|romantic/]
];
function guessGenre(book, sources) {
  const existing = [...new Set(state.livros.map(b => String(b.genero || '').trim()).filter(Boolean))];
  const subj = norm(sources.map(s => s.assuntos).join(' ; '));
  const text = norm([book.titulo, book.subtitulo, book.sinopse].join(' '));
  // 1) Algum gênero da planilha aparece nos assuntos das fontes?
  const direct = existing.filter(g => !GENERIC.test(norm(g)) && subj.includes(norm(g))).sort((a, b) => b.length - a.length)[0];
  if (direct) return direct;
  // 2) Conceito pelo assunto (mais confiável) ou pela sinopse; usa o nome que já existe na planilha
  const hit = GENRES.find(([, re]) => re.test(subj)) || GENRES.find(([, re]) => re.test(text));
  if (!hit) return '';
  return existing.find(g => hit[2].test(norm(g))) || hit[0];
}

// Data de cadastro como AAAA-MM-DD, aceite a planilha "2026-12-05", "05/12/2026" ou "5/12/2026 14:30".
function regDate(b) {
  const v = String(b.cadastrado_em || '').trim();
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

/* ---------- Leitores ---------- */
const myName = () => (cfg().nome || 'Alfredo').trim();
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
// "Alfredo (2026-11-20); Maria; Ana (lendo 2026-12-01); Bia (quero ler)" <-> [{nome, data, lendo, quero}]
function parseReaders(txt) {
  return String(txt || '').split(';').map(x => x.trim()).filter(Boolean).map(x => {
    const m = x.match(/^(.*?)\s*(?:\((lendo|quero ler)?\s*(\d{4}-\d{2}-\d{2})?\))?$/i);
    const st = (m && m[2] || '').toLowerCase();
    return { nome: (m ? m[1] : x).trim(), data: m && m[3] || '', lendo: st === 'lendo', quero: st === 'quero ler' };
  });
}
const formatReaders = list => list.filter(r => r.nome).map(r =>
  r.lendo || r.quero ? `${r.nome} (${r.lendo ? 'lendo' : 'quero ler'}${r.data ? ' ' + r.data : ''})` : r.data ? `${r.nome} (${r.data})` : r.nome).join('; ');
const myEntry = b => parseReaders(b.leituras).find(r => norm(r.nome) === norm(myName()));
const readByMe = b => { const r = myEntry(b); return !!r && !r.lendo && !r.quero; };
const readingByMe = b => !!myEntry(b)?.lendo;
const wantByMe = b => !!myEntry(b)?.quero;
const myReadDate = b => (myEntry(b) || {}).data;

function addReaderRow(r = { nome: '', data: '' }) {
  const div = document.createElement('div'); div.className = 'reader-row';
  if (r.lendo) div.dataset.lendo = '1';
  if (r.quero) div.dataset.quero = '1';
  div.innerHTML = `<input type="text" placeholder="Nome" list="dl-leitor" value="${esc(r.nome)}">
    <input type="date" value="${esc(r.data)}" aria-label="${r.lendo ? 'Começou em' : r.quero ? 'Anotado em' : 'Leu em'}">${r.lendo ? '<span class="tag">lendo</span>' : r.quero ? '<span class="tag">quero ler</span>' : ''}<button type="button" class="ic" aria-label="Remover"><svg><use href="#i-x"/></svg></button>`;
  div.querySelector('button').onclick = () => div.remove();
  $('#readers').appendChild(div);
  return div;
}
function readersFromForm() {
  return [...document.querySelectorAll('#readers .reader-row')].map(d => ({
    nome: d.querySelector('[type=text]').value.trim(), data: d.querySelector('[type=date]').value, lendo: !!d.dataset.lendo, quero: !!d.dataset.quero }));
}
function setMyRow(lendo, quero = false) {
  const rows = [...document.querySelectorAll('#readers .reader-row')];
  const mine = rows.find(d => norm(d.querySelector('[type=text]').value) === norm(myName()));
  if (mine) mine.remove();
  addReaderRow({ nome: myName(), data: today(), lendo, quero });
}
const iRead = () => setMyRow(false);
const iReading = () => setMyRow(true);
const iWant = () => setMyRow(false, true);

function fillDatalists() {
  const uniq = arr => [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const fill = (id, vals) => $(id).innerHTML = uniq(vals).map(v => `<option value="${esc(v)}">`).join('');
  fill('#dl-genero', state.livros.map(b => b.genero));
  fill('#dl-dono', [myName(), ...state.livros.map(b => b.dono)]);
  fill('#dl-local', state.livros.map(b => b.localizacao));
  fill('#dl-obra', state.livros.map(b => b.obra));
  fill('#dl-leitor', [myName(), ...state.livros.flatMap(b => parseReaders(b.leituras).map(r => r.nome))]);
}

/* ---------- Formulário do livro ---------- */
function fillForm(book) {
  const f = $('#form-book');
  for (const el of f.elements) if (el.name) el.value = fixCaps(el.name, String(book[el.name] ?? ''));
  f.elements.cdd.value = cddOf(book);
  $('#f-isbn-lbl').textContent = !book.isbn || hasIsbn(book) ? 'ISBN' : 'Sem ISBN (código interno)';
  const isNew = !findBook(book.isbn);
  if (isNew && pendingPego && !isPego(book)) f.elements.pego_por.value = myName();
  setPegoFields(f.elements.pego_por.value);
  if (!book.dono && isNew && !isPego({ pego_por: f.elements.pego_por.value })) f.elements.dono.value = DONO_PADRAO;
  if (pendingVol && !book.obra && !state.livros.some(b => b.isbn === book.isbn))
    for (const k of ['obra', 'volume', 'volumes']) f.elements[k].value = pendingVol[k];
  $('#f-isvol').checked = !!f.elements.obra.value.trim();
  $('#vol-fields').classList.toggle('hidden', !$('#f-isvol').checked);
  if (pendingBox && !book.box && !state.livros.some(b => b.isbn === book.isbn) && boxById(pendingBox)) f.elements.box.value = pendingBox;
  setBoxFields(f.elements.box.value);
  $('#readers').innerHTML = '';
  parseReaders(book.leituras).forEach(r => addReaderRow(r));
  fillDatalists();
  $('#cover-preview').src = book.capa || PLACEHOLDER;
  showCoverOptions(book._covers || []);
  f.classList.remove('hidden');
  f.scrollIntoView({ behavior: 'smooth' });
}

// onNew: quando existe, oferece criar um cadastro novo e separado (outra edição ou editora).
function askCopy(existing, onNew) {
  const st = $('#lookup-status');
  $('#form-book').classList.add('hidden');
  const ed = [existing.editora, existing.ano].filter(Boolean).join(', ');
  st.innerHTML = `<span class="copy-ask"><b>"${esc(existing.titulo)}" já está no acervo</b>${ed ? ` (${esc(ed)})` : ''}. É mais um exemplar desta mesma edição?
    <span class="row"><button type="button" class="primary small" data-copy="1">Sim, mais um exemplar</button>
    ${onNew ? '<button type="button" class="small" data-copy="new">Não, é outra edição: cadastro novo</button>' : ''}
    <button type="button" class="small" data-copy="0">Só abrir o cadastro existente</button></span></span>`;
  st.onclick = e => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    st.onclick = null;
    if (b.dataset.copy === 'new') { st.textContent = ''; onNew(); }
    else if (b.dataset.copy === '1') {
      const n = (parseInt(existing.exemplares, 10) || 1) + 1;
      const donos = String(existing.dono || '').split(/\s*;\s*/).filter(Boolean);
      if (!donos.some(d => norm(d) === norm(myName()))) donos.push(myName());
      fillForm({ ...existing, exemplares: String(n), dono: donos.join('; ') });
      st.textContent = `Agora são ${n} exemplares. Confira e toque em salvar.`;
    } else { fillForm(existing); st.textContent = 'Você pode editar os dados deste livro.'; }
  };
}

async function handleIsbn(raw) {
  if (looksCdd(raw)) { openOldBox({ cdd: cleanCdd(raw) }); return; }
  const isbn = normalizeIsbn(raw);
  if (!isbn) { toast('ISBN inválido: ' + raw); return; }
  await stopScan();
  $('#isbn-input').value = isbn;
  const pego = state.pegos.find(b => b.isbn === isbn);
  if (pego) {
    fillForm(pego);
    $('#lookup-status').textContent = `Este livro já está cadastrado como pego emprestado de ${pego.dono || 'outra pessoa'}. Você pode editar os dados.`;
    return;
  }
  const existing = state.livros.find(b => b.isbn === isbn);
  if (existing) {
    askCopy(existing); return;
  }
  fillForm({ isbn });
  const book = await lookup(isbn);
  fillForm(book);
}

/* ---------- Busca por título (Google Books e Open Library) ---------- */
const isbn13Of = ids => { const x = (ids || []).map(i => String(i.identifier || i).replace(/[^0-9X]/gi, ''));
  return x.find(i => i.length === 13) || x.map(i => i.length === 10 ? normalizeIsbn(i) : null).find(Boolean) || ''; };
async function searchTitle(q) {
  const enc = encodeURIComponent(q), out = [];
  const add = r => { if (r.isbn && !out.some(o => o.isbn === r.isbn)) out.push(r); };
  const [g, o] = await Promise.all([
    getJson(`https://www.googleapis.com/books/v1/volumes?q=${enc}&maxResults=20&printType=books`),
    getJson(`https://openlibrary.org/search.json?q=${enc}&limit=10&fields=title,author_name,publisher,first_publish_year,isbn,cover_i`)
  ]);
  for (const it of g?.items || []) {
    const v = it.volumeInfo || {};
    add({ isbn: isbn13Of(v.industryIdentifiers), titulo: v.title, autores: (v.authors || []).join(', '),
      editora: v.publisher || '', ano: (v.publishedDate || '').slice(0, 4),
      capa: (v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail || '').replace(/^http:/, 'https:') });
  }
  for (const d of o?.docs || []) {
    const isbns = (d.isbn || []).filter(i => /^97[89]\d{10}$/.test(i));
    isbns.sort((a, b) => (/^97865|^97885/.test(b) ? 1 : 0) - (/^97865|^97885/.test(a) ? 1 : 0));
    for (const i of isbns.slice(0, 3)) add({ isbn: i, titulo: d.title, autores: (d.author_name || []).join(', '),
      editora: (d.publisher || [])[0] || '', ano: d.first_publish_year || '',
      capa: `https://covers.openlibrary.org/b/isbn/${i}-S.jpg?default=false` });
  }
  return out;
}
async function runTitleSearch() {
  const q = $('#title-input').value.trim(), box = $('#title-results');
  if (q.length < 2) { box.innerHTML = ''; return; }
  if (looksCdd(q)) { box.innerHTML = ''; $('#title-input').value = ''; openOldBox({ cdd: cleanCdd(q) }); return; }
  box.innerHTML = '<p class="muted">Buscando…</p>';
  const res = await searchTitle(q);
  if ($('#title-input').value.trim() !== q) return;
  box.innerHTML = res.length ? `<p class="muted small">${res.length} edições encontradas. Toque na que você tem:</p>` + res.map(r => {
    const have = state.livros.some(b => b.isbn === r.isbn);
    return `<button type="button" class="tr" data-isbn="${esc(r.isbn)}">
      <span class="cv">${r.capa ? `<img src="${esc(r.capa)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>
      <span class="grow"><b>${esc(r.titulo || '')}</b><span>${esc(r.autores || '')}</span>
      <small>${esc([r.editora, r.ano].filter(Boolean).join(' · '))}</small><small class="isbn">ISBN ${esc(r.isbn)}${have ? ' · já no acervo' : ''}</small></span></button>`;
  }).join('') : '<p class="muted">Nada encontrado. Tente outro título ou inclua o autor.</p>';
}

/* ---------- Livros antigos, sem ISBN (busca por título, autor, editora e CDD) ---------- */
// O CDD é uma classificação por assunto (ex.: 869.3 = romance em português): não identifica um livro.
// Por isso ele filtra a busca por título/autor/editora no Open Library, e fica guardado no cadastro.
const hasIsbn = b => /^\d{13}$/.test(String(b?.isbn || ''));
const newKey = () => 'SEM-ISBN-' + Date.now().toString(36).toUpperCase();
const CDD_NOTE = /\bCDD:?\s*(\d{3}(?:\.\d+)?)/i;
const cleanCdd = s => String(s || '').replace(/^\s*cdd[:\s-]*/i, '').replace(/(\d),(\d)/g, '$1.$2').trim();
const cddOf = b => b?.cdd || (String(b?.notas || '').match(CDD_NOTE) || [])[1] || '';
const looksCdd = s => { const t = String(s || '').trim(); return /^(cdd[:\s-]*)?\d{3}([.,]\d+)?(\s.*)?$/i.test(t) && t.replace(/\D/g, '').length < 10; };
let oldResults = [];
const oldParams = () => { const f = $('#form-old'); return { titulo: f.elements.titulo.value.trim(), autor: f.elements.autor.value.trim(), editora: f.elements.editora.value.trim(), cdd: cleanCdd(f.elements.cdd.value) }; };
function openOldBox(p = {}) {
  const box = $('#old-box'), f = $('#form-old');
  box.open = true; $('#isbn-input').value = '';
  for (const k of Object.keys(p)) if (f.elements[k]) f.elements[k].value = p[k];
  $('#lookup-status').textContent = p.cdd ? `CDD ${p.cdd} é um número de assunto, não de um livro só. Digite também o título ou o autor e toque em Buscar.` : '';
  box.scrollIntoView({ behavior: 'smooth' });
  (p.titulo ? f.elements.autor : f.elements.titulo).focus();
}
const yearOf = d => (String(d || '').match(/\b(1[5-9]|20)\d{2}\b/) || [''])[0];
async function searchOld(p) {
  const cdd = p.cdd.split(/\s/)[0];
  const olUrl = c => {
    const u = new URLSearchParams();
    if (p.titulo) u.set('title', p.titulo);
    if (p.autor) u.set('author', p.autor);
    if (p.editora) u.set('publisher', p.editora);
    if (c) u.set('ddc', c + '*');
    u.set('fields', 'key,title,subtitle,author_name,publisher,first_publish_year,number_of_pages_median,subject,cover_i,ddc,edition_count');
    u.set('limit', '20');
    return 'https://openlibrary.org/search.json?' + u;
  };
  const gq = [p.titulo && 'intitle:' + p.titulo, p.autor && 'inauthor:' + p.autor, p.editora && 'inpublisher:' + p.editora].filter(Boolean).join(' ');
  const [o, g] = await Promise.all([getJson(olUrl(cdd)),
    gq ? getJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(gq)}&maxResults=20&printType=books`) : null]);
  let docs = o?.docs || [], aviso = '';
  // CDD muito específico (ex.: 869.935) às vezes não bate: tenta só a classe principal, depois sem CDD.
  if (!docs.length && cdd.length > 3) { docs = (await getJson(olUrl(cdd.slice(0, 3))))?.docs || []; if (docs.length) aviso = `Nada com CDD ${cdd} exato; mostrando a classe ${cdd.slice(0, 3)}.`; }
  if (!docs.length && cdd && (p.titulo || p.autor || p.editora)) { docs = (await getJson(olUrl('')))?.docs || []; if (docs.length) aviso = `Nada com esse CDD; mostrando resultados sem filtrar pelo CDD.`; }
  const out = docs.map(d => ({ tipo: 'obra', key: d.key, titulo: d.title, subtitulo: d.subtitle || '', autores: (d.author_name || []).join('; '),
    editora: (d.publisher || [])[0] || '', ano: d.first_publish_year || '', paginas: d.number_of_pages_median || '',
    assuntos: (d.subject || []).slice(0, 5).join('; '), cdd: (d.ddc || []).find(x => !cdd || x.startsWith(cdd.slice(0, 3))) || (d.ddc || [])[0] || '',
    edicoes: d.edition_count || 0, capa: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '', fonte: 'Open Library' }));
  // Google Books só entra quando não há filtro de CDD (ele não sabe o CDD).
  if (!cdd || !out.length) for (const it of g?.items || []) {
    const v = it.volumeInfo || {};
    out.push({ tipo: 'ed', isbn: isbn13Of(v.industryIdentifiers), titulo: v.title, subtitulo: v.subtitle || '', autores: (v.authors || []).join('; '),
      editora: v.publisher || '', ano: yearOf(v.publishedDate), paginas: v.pageCount || '', assuntos: (v.categories || []).join('; '),
      sinopse: v.description || '', capa: (v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:'), fonte: 'Google Books' });
  }
  return { out, aviso };
}
function oldRow(r, i) {
  const meta = r.tipo === 'obra'
    ? [r.ano && 'desde ' + r.ano, r.edicoes > 1 && r.edicoes + ' edições', r.cdd && 'CDD ' + r.cdd].filter(Boolean).join(' · ')
    : [r.editora, r.ano, r.paginas && r.paginas + ' p.', r.cdd && 'CDD ' + r.cdd].filter(Boolean).join(' · ');
  const tag = r.isbn ? 'ISBN ' + r.isbn : r.tipo === 'obra' ? 'Toque para ver as edições' : 'Sem ISBN';
  return `<button type="button" class="tr" data-old="${i}">
    <span class="cv">${r.capa ? `<img src="${esc(r.capa)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>
    <span class="grow"><b>${esc(r.titulo || '')}</b><span>${esc(r.autores || '')}</span>
    <small>${esc(meta)}</small><small class="isbn">${esc(tag)}</small></span></button>`;
}
async function runOldSearch() {
  const p = oldParams(), box = $('#old-results');
  if (!p.titulo && !p.autor && !p.editora && !p.cdd) { box.innerHTML = '<p class="muted">Preencha pelo menos o título, o autor ou o CDD.</p>'; return; }
  box.innerHTML = '<p class="muted">Buscando no Open Library e no Google Books…</p>';
  $('#lookup-status').textContent = '';
  const { out, aviso } = await searchOld(p);
  oldResults = out;
  box.innerHTML = (aviso ? `<p class="muted small">${esc(aviso)}</p>` : '') + (out.length
    ? `<p class="muted small">${out.length} resultado(s). Toque no seu livro:</p>` + out.map(oldRow).join('')
    : '<p class="muted">Nada encontrado. Tente só o sobrenome do autor ou parte do título.</p>') +
    `<button type="button" class="link small" data-old-manual>Não achei: cadastrar à mão com esses dados</button>`;
}
// Edições de uma obra no Open Library: as sem ISBN (antigas) primeiro, das mais velhas às mais novas.
async function showEditions(w) {
  const box = $('#old-results');
  box.innerHTML = '<p class="muted">Buscando as edições…</p>';
  const d = await getJson(`https://openlibrary.org${w.key}/editions.json?limit=200`);
  const eds = (d?.entries || []).map(e => ({ tipo: 'ed', key: w.key, isbn: isbn13Of([...(e.isbn_13 || []), ...(e.isbn_10 || [])]),
    titulo: e.title || w.titulo, subtitulo: e.subtitle || '', autores: w.autores, editora: (e.publishers || [])[0] || '',
    ano: yearOf(e.publish_date), paginas: e.number_of_pages || (String(e.pagination || '').match(/\d+/) || [''])[0],
    assuntos: w.assuntos, cdd: (e.dewey_decimal_class || [])[0] || w.cdd, capa: e.covers?.[0] > 0 ? `https://covers.openlibrary.org/b/id/${e.covers[0]}-M.jpg` : '',
    lingua: (e.languages || []).map(l => l.key.split('/').pop()).join(','), fonte: 'Open Library' }));
  eds.sort((a, b) => (!!a.isbn - !!b.isbn) || ((/por/.test(b.lingua) ? 1 : 0) - (/por/.test(a.lingua) ? 1 : 0)) || ((+a.ano || 9999) - (+b.ano || 9999)));
  const base = oldResults.length;
  oldResults = [...oldResults, { ...w, tipo: 'geral' }, ...eds];
  box.innerHTML = `<button type="button" class="link small" data-old-back>‹ Voltar aos resultados</button>
    <p class="muted small"><b>${esc(w.titulo)}</b>: ${eds.length} edição(ões). Toque na sua, ou use os dados gerais da obra.</p>
    <button type="button" class="small" data-old="${base}">Usar os dados gerais da obra</button>` +
    eds.map((r, i) => oldRow(r, base + 1 + i)).join('');
}
async function fillOldBook(r = {}, opts = {}) {
  const p = oldParams();
  const book = { isbn: newKey(), titulo: r.titulo || p.titulo, subtitulo: r.subtitulo || '', autores: r.autores || p.autor,
    editora: r.editora || p.editora, ano: String(r.ano || ''), paginas: String(r.paginas || ''), assuntos: r.assuntos || '',
    sinopse: r.sinopse || '', cdd: r.cdd || p.cdd, capa: r.capa ? r.capa.replace('-M.jpg', '-L.jpg') : '', fonte: r.fonte || 'manual' };
  const dup = book.titulo && state.livros.find(b => norm(b.titulo) === norm(book.titulo) && norm(firstAuthor(b.autores)) === norm(firstAuthor(book.autores)) && (!book.ano || !b.ano || b.ano === book.ano)
    && (!book.editora || !b.editora || norm(b.editora) === norm(book.editora)));
  $('#old-results').innerHTML = '';
  if (dup && !opts.novo) { askCopy(dup, () => fillOldBook(r, { novo: true })); return; }
  fillForm(book);
  const st = $('#lookup-status');
  if (!r.titulo) { st.textContent = 'Preencha os dados do livro e salve. Ele fica com um código interno no lugar do ISBN.'; return; }
  st.textContent = 'Procurando sinopse e capa…';
  if (r.key && !book.sinopse) {
    const w = await getJson(`https://openlibrary.org${r.key}.json`);
    const desc = typeof w?.description === 'string' ? w.description : w?.description?.value;
    if (desc) $('#form-book').elements.sinopse.value = cleanText(desc).slice(0, 3000);
  }
  const covers = await findCovers(book, [book.capa]);
  showCoverOptions(covers);
  if (covers[0]) { $('#form-book').elements.capa.value = covers[0]; $('#cover-preview').src = covers[0]; }
  st.textContent = `Dados do ${book.fonte}. Confira, complete o que faltar e salve. Como não tem ISBN, o livro fica com um código interno.`;
}

/* ---------- Leitura do código de barras ---------- */
// Caminho principal: câmera própria + BarcodeDetector nativo (Chrome/Android).
// Reserva: biblioteca html5-qrcode (iPhone e navegadores sem BarcodeDetector).
const NATIVE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'code_128'];
let scanner = null;      // html5-qrcode (reserva)
let camStream = null;    // câmera própria
let camTimer = null;
let detector = null;

async function getDetector() {
  if (detector !== null) return detector;
  detector = false;
  try {
    if ('BarcodeDetector' in window) {
      const ok = await BarcodeDetector.getSupportedFormats();
      if (ok.includes('ean_13')) detector = new BarcodeDetector({ formats: NATIVE_FORMATS.filter(f => ok.includes(f)) });
    }
  } catch { detector = false; }
  return detector;
}
function libConfig() {
  const F = Html5QrcodeSupportedFormats;
  return { formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.CODE_128], verbose: false,
           experimentalFeatures: { useBarCodeDetectorIfSupported: true } };
}
const scanning = () => !!(camStream || scanner);
function scanStatus(msg) { $('#lookup-status').textContent = msg; }
function onCode(text) {
  if (!normalizeIsbn(text)) return false;
  navigator.vibrate?.(80); handleIsbn(text); return true;
}
function cameraError(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError')
    return 'O navegador bloqueou a câmera. Feche balões/janelas flutuantes de outros apps, permita a câmera para este site e tente de novo. Se estiver dentro de outro app, abra o link direto no Chrome.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Nenhuma câmera encontrada.';
  if (n === 'NoFrames') return 'A câmera abriu mas não mandou imagem. Feche outros apps que usam a câmera, recarregue a página ou use "Foto do código".';
  if (n === 'NotReadableError') return 'A câmera está em uso por outro app. Feche-o e tente de novo.';
  return 'Não consegui abrir a câmera (' + (e?.message || e) + '). Use "Foto do código" ou digite o ISBN.';
}

async function startScan() {
  if (scanning()) return stopScan();
  $('#ver').textContent = 'v66 · ' + ('BarcodeDetector' in window ? 'nativo' : 'biblioteca');
  if (!navigator.mediaDevices?.getUserMedia) { scanStatus('Este navegador não dá acesso à câmera. Use "Foto do código".'); return; }
  scanButton(true);
  scanStatus('Abrindo a câmera…');
  const det = await getDetector();
  try {
    if (det) await startNative(det); else await startLib();
    scanStatus('Aponte para o código de barras do livro.' + (camStream ? ' (' + camLabel() + ')' : ''));
  } catch (e) {
    await stopScan();
    scanStatus('⚠️ ' + cameraError(e));
  }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
let camList = [];      // câmeras disponíveis (deviceId, label)
let camIndex = 0;

async function openCamera(constraints) {
  const video = $('#cam');
  if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
  camStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints });
  video.srcObject = camStream;
  $('#cam-box').classList.add('live');
  video.play().catch(() => { });
  // Espera chegar imagem de verdade (até 4 s).
  for (let i = 0; i < 20; i++) { if (video.videoWidth > 0 && video.readyState >= 2) return true; await wait(200); }
  return false;
}
function camLabel() {
  const t = camStream?.getVideoTracks()[0]; const v = $('#cam');
  return `${t?.label || 'câmera'} ${v.videoWidth}x${v.videoHeight}`;
}
async function listBackCameras() {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  const back = all.filter(d => /back|rear|traseira|environment|facing back/i.test(d.label));
  const front = all.filter(d => !back.includes(d));
  return [...back, ...front];
}

async function startNative(det) {
  const saved = localStorage.getItem('livros.cam');
  let ok = false;
  if (saved) { try { ok = await openCamera({ deviceId: { exact: saved } }); } catch { } }
  if (!ok) ok = await openCamera({ facingMode: { ideal: 'environment' } });
  camList = await listBackCameras();
  if (!ok) {
    // Alguns celulares escolhem uma câmera que não manda imagem: testa as outras.
    for (let i = 0; i < camList.length && !ok; i++) {
      scanStatus(`Testando câmera ${i + 1} de ${camList.length}…`);
      try { ok = await openCamera({ deviceId: { exact: camList[i].deviceId } }); camIndex = i; } catch { }
    }
  }
  if (!ok) throw Object.assign(new Error('nenhuma câmera mandou imagem'), { name: 'NoFrames' });
  const cur = camStream.getVideoTracks()[0]?.getSettings?.().deviceId;
  if (cur) { localStorage.setItem('livros.cam', cur); camIndex = Math.max(0, camList.findIndex(d => d.deviceId === cur)); }
  $('#btn-switch').classList.toggle('hidden', camList.length < 2);
  startDetecting(det);
}

async function switchCamera() {
  if (!camStream || camList.length < 2) return;
  clearInterval(camTimer);
  for (let n = 0; n < camList.length; n++) {
    camIndex = (camIndex + 1) % camList.length;
    scanStatus(`Trocando para câmera ${camIndex + 1} de ${camList.length}…`);
    let ok = false;
    try { ok = await openCamera({ deviceId: { exact: camList[camIndex].deviceId } }); } catch { }
    if (ok) {
      localStorage.setItem('livros.cam', camList[camIndex].deviceId);
      scanStatus(`Câmera ${camIndex + 1} de ${camList.length}: ${camLabel()}. Aponte para o código de barras.`);
      return startDetecting(await getDetector());
    }
  }
  scanStatus('⚠️ Nenhuma câmera mandou imagem. Use "Foto do código".');
}

function startDetecting(det) {
  const video = $('#cam');
  let busy = false;
  clearInterval(camTimer);
  camTimer = setInterval(async () => {
    if (busy || video.readyState < 2) return;
    busy = true;
    try {
      const codes = await det.detect(video);
      for (const c of codes) if (onCode(c.rawValue)) break;
    } catch { } finally { busy = false; }
  }, 250);
}

async function startLib() {
  if (typeof Html5Qrcode === 'undefined') throw new Error('leitor não carregou; verifique a internet');
  scanner = new Html5Qrcode('reader', libConfig());
  await scanner.start({ facingMode: 'environment' },
    { fps: 10, qrbox: (w, h) => ({ width: Math.floor(Math.min(w * 0.9, 360)), height: Math.floor(Math.min(h * 0.5, 180)) }) },
    text => onCode(text));
}

async function stopScan() {
  clearInterval(camTimer); camTimer = null;
  if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
  const v = $('#cam'); v.srcObject = null; $('#cam-box').classList.remove('live'); $('#btn-switch').classList.add('hidden');
  if (scanner) {
    try { if (scanner.isScanning) await scanner.stop(); scanner.clear(); } catch { }
    scanner = null;
  }
  scanButton(false);
}
function scanButton(on) {
  const b = $('#btn-scan'); b.classList.toggle('on', on);
  b.setAttribute('aria-label', on ? 'Parar câmera' : 'Escanear código');
  b.querySelector('use').setAttribute('href', on ? '#i-stop' : '#i-scan');
}

async function scanFile(file) {
  await stopScan();
  scanStatus('Lendo a foto…');
  const det = await getDetector();
  try {
    if (det) {
      const bmp = await createImageBitmap(file);
      const codes = await det.detect(bmp);
      if (codes.some(c => onCode(c.rawValue))) return;
    }
    if (typeof Html5Qrcode !== 'undefined') {
      const s = new Html5Qrcode('reader', libConfig());
      try { if (onCode(await s.scanFile(file, false))) return; } finally { try { s.clear(); } catch { } }
    }
    throw new Error();
  } catch {
    scanStatus('Não achei um código de barras na foto. Tente de mais perto, com boa luz, ou digite o ISBN.');
  }
}

/* ---------- Foto da capa ---------- */
function resizeImage(file, max = 800) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src); res(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = rej; img.src = URL.createObjectURL(file);
  });
}
let coverUpload = null;
function uploadCover(file) { // Foto tirada agora: abre o recorte antes de enviar.
  resizeImage(file, 1600).then(dataUrl => openCropper(dataUrl, true))
    .catch(() => { $('#lookup-status').textContent = '⚠️ Não consegui abrir a foto.'; });
}
function sendCover(dataUrl) {
  coverUpload = (async () => {
    const f = $('#form-book'); const isbn = f.elements.isbn.value;
    const status = $('#lookup-status');
    try {
      $('#cover-preview').src = dataUrl;
      status.textContent = 'Enviando a foto da capa para o seu Google Drive…';
      const { url } = await api('uploadCover', { isbn, dataUrl });
      f.elements.capa.value = url;
      // Livro já cadastrado: grava a capa na planilha na hora.
      const existing = findBook(isbn);
      if (existing) {
        const saved = await api('saveBook', { book: { ...existing, capa: url } });
        Object.assign(existing, saved); persist(); render();
        status.textContent = 'Capa salva na planilha ✔️';
      } else status.textContent = 'Capa enviada ✔️ Agora toque em "Salvar na planilha".';
    } catch (e) { status.textContent = '⚠️ Não consegui salvar a capa: ' + e.message; }
    finally { coverUpload = null; }
  })();
}

/* ---------- Recortar a capa ---------- */
// Carrega a imagem de forma que o canvas possa exportá-la; se o site não deixar (CORS), passa por um proxy de imagens.
function loadCropImage(src) {
  const load = u => new Promise((res, rej) => {
    const img = new Image();
    if (!u.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.onload = () => res(img); img.onerror = rej; img.src = u;
  });
  if (src.startsWith('data:')) return load(src);
  const proxy = 'https://images.weserv.nl/?url=' + encodeURIComponent(src.replace(/^https?:\/\//, ''));
  return load(src).catch(() => load(proxy));
}
const crop = { img: null, rot: 0, fromPhoto: false, box: null, src: null, scale: 1 };
async function openCropper(src, fromPhoto = false) {
  Object.assign(crop, { img: null, rot: 0, fromPhoto, src });
  const stage = $('#crop-stage');
  stage.innerHTML = '<p class="muted">Carregando a imagem…</p>';
  $('#crop-ok').disabled = true;
  $('#dlg-crop').showModal();
  try { crop.img = await loadCropImage(src); }
  catch { if (crop.src === src) stage.innerHTML = '<p class="muted">Não consegui abrir esta imagem para recortar. Tente fotografar a capa ou escolher outra imagem.</p>'; return; }
  if (crop.src !== src) return;
  drawCropStage(true);
}
function cropSource() { // Canvas com a imagem já girada, em tamanho real (até 1600 px)
  const { img, rot } = crop;
  const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
  const c = document.createElement('canvas');
  const side = rot % 180 !== 0;
  c.width = side ? h : w; c.height = side ? w : h;
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2); g.rotate(rot * Math.PI / 180); g.drawImage(img, -w / 2, -h / 2, w, h);
  return c;
}
function drawCropStage(reset) {
  const stage = $('#crop-stage');
  const src = crop.srcCanvas = cropSource();
  const maxW = Math.min((stage.clientWidth || 500) - 32, 520), maxH = Math.max(260, Math.min(window.innerHeight * 0.58, 560));
  const k = crop.scale = Math.min(maxW / src.width, maxH / src.height, 1.5);
  const view = document.createElement('canvas');
  view.width = Math.round(src.width * k); view.height = Math.round(src.height * k);
  view.getContext('2d').drawImage(src, 0, 0, view.width, view.height);
  stage.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.style.cssText = `position:relative;width:${view.width}px;height:${view.height}px`;
  wrap.appendChild(view);
  const box = document.createElement('div'); box.className = 'crop-box';
  box.innerHTML = ['nw', 'ne', 'sw', 'se'].map(h => `<span class="crop-h" data-h="${h}"></span>`).join('');
  wrap.appendChild(box); stage.appendChild(wrap);
  crop.W = view.width; crop.H = view.height; crop.el = box;
  if (reset || !crop.box) crop.box = { x: 0, y: 0, w: crop.W, h: crop.H };
  placeCropBox(); $('#crop-ok').disabled = false;
  box.onpointerdown = cropDrag;
}
function placeCropBox() {
  const b = crop.box;
  Object.assign(crop.el.style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });
}
function cropDrag(ev) {
  ev.preventDefault();
  const h = ev.target.dataset?.h || 'move';
  const start = { ...crop.box }, x0 = ev.clientX, y0 = ev.clientY, MIN = 30;
  const el = crop.el; el.setPointerCapture(ev.pointerId);
  const move = e => {
    const dx = e.clientX - x0, dy = e.clientY - y0, b = { ...start };
    if (h === 'move') {
      b.x = Math.max(0, Math.min(crop.W - b.w, start.x + dx));
      b.y = Math.max(0, Math.min(crop.H - b.h, start.y + dy));
    } else {
      let l = start.x, t = start.y, r = start.x + start.w, bt = start.y + start.h;
      if (h.includes('w')) l = Math.max(0, Math.min(r - MIN, l + dx));
      if (h.includes('e')) r = Math.min(crop.W, Math.max(l + MIN, r + dx));
      if (h.includes('n')) t = Math.max(0, Math.min(bt - MIN, t + dy));
      if (h.includes('s')) bt = Math.min(crop.H, Math.max(t + MIN, bt + dy));
      Object.assign(b, { x: l, y: t, w: r - l, h: bt - t });
    }
    crop.box = b; placeCropBox();
  };
  const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}
function cropResult() {
  const src = crop.srcCanvas, k = crop.scale, b = crop.box;
  const sx = Math.round(b.x / k), sy = Math.round(b.y / k);
  const sw = Math.max(1, Math.min(src.width - sx, Math.round(b.w / k))), sh = Math.max(1, Math.min(src.height - sy, Math.round(b.h / k)));
  const z = Math.min(1, 800 / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * z); c.height = Math.round(sh * z);
  c.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
function openCoverCrop() {
  const capa = $('#form-book').elements.capa.value || $('#cover-preview').getAttribute('src') || '';
  if (!capa || capa === PLACEHOLDER) { toast('Este livro ainda não tem capa. Fotografe ou procure uma primeiro.'); return; }
  openCropper(capa);
}

/* ---------- Salvar / excluir ---------- */
async function saveBook(ev) {
  ev.preventDefault();
  const f = ev.target; const book = {};
  const btn = f.querySelector('[type=submit]'); btn.disabled = true;
  if (coverUpload) { $('#lookup-status').textContent = 'Aguardando o envio da foto…'; await coverUpload; }
  f.elements.pego_por.value = $('#f-ispego').checked ? $('#f-pegopor').value : '';
  const pegoNovo = !!f.elements.pego_por.value;
  if (pegoNovo && serverHasPego === false) {
    toast('⚠️ Antes, atualize o script da planilha: acrescente , \'pego_por\' no fim da lista COLS_LIVROS e publique uma nova versão.', 9000);
    btn.disabled = false; return;
  }
  if (pegoNovo && state.livros.some(b => b.isbn === f.elements.isbn.value) && !(isEdit() && state.current?.isbn === f.elements.isbn.value)) {
    toast('⚠️ Este ISBN já é de um livro do acervo. Não dá para cadastrar o mesmo ISBN como pego emprestado.', 6000);
    btn.disabled = false; return;
  }
  // Mantém a data de devolução quando edita um livro pego que já foi devolvido.
  if (pegoNovo && isEdit() && state.current && pegoDevolvido(state.current) && pegoQuem(state.current) === f.elements.pego_por.value)
    f.elements.pego_por.value = state.current.pego_por;
  if (!pegoNovo) f.elements.leituras.value = formatReaders(readersFromForm());
  if (!$('#f-isvol').checked) for (const k of ['obra', 'volume', 'volumes']) f.elements[k].value = '';
  for (const el of f.elements) if (el.name) book[el.name] = fixCaps(el.name, el.value.trim());
  book.cdd = cleanCdd(book.cdd);
  const boxSelf = $('#f-isbox').checked && $('#f-boxrole').value === 'box';
  if (boxSelf) Object.assign(book, { box: book.isbn, volumes: String(parseInt($('#f-boxqtd').value, 10) || ''), obra: '', volume: '' });
  else book.box = $('#f-isbox').checked ? $('#f-boxsel').value : '';
  // Script antigo da planilha (sem a coluna cdd): guarda o CDD nas notas para não perder.
  if (serverHasCdd === false && book.cdd && !CDD_NOTE.test(book.notas)) book.notas = [book.notas, 'CDD ' + book.cdd].filter(Boolean).join(' · ');
  try {
    const saved = await api('saveBook', { book });
    putBook(saved);
    persist(); render(); pendingVol = null; pendingPego = false;
    const newBox = boxSelf && !isEdit();
    if (newBox) pendingBox = saved.isbn;
    const warn = (book.obra || +book.exemplares > 1) && serverHasObra === false ? 'obra e volume' : book.box && serverHasBox === false ? 'o box' : '';
    toast(warn ? `⚠️ Salvo, mas atualize o script da planilha para guardar ${warn}.` : newBox ? 'Box salvo ✔️ Agora escaneie os livros dele.' : isPego(saved) && !isEdit() ? 'Livro pego emprestado salvo ✔️ Ele aparece em Emprestados.' : 'Livro salvo na planilha ✔️', warn ? 6000 : 2500);
    if (isEdit()) { state.current = saved; setTimeout(() => leaveEdit(saved.isbn), 700); } else resetAdd();
  } catch (e) { toast('⚠️ ' + e.message); } finally { btn.disabled = false; }
}
function resetAdd() {
  $('#form-book').classList.add('hidden'); $('#form-book').reset();
  $('#isbn-input').value = ''; $('#lookup-status').textContent = '';
  $('#title-input').value = ''; $('#title-results').innerHTML = '';
  $('#form-old').reset(); $('#old-results').innerHTML = ''; $('#old-box').open = false;
  showBoxBanner();
}
const persist = () => localStorage.setItem('livros.cache', JSON.stringify({ livros: [...state.livros, ...state.pegos], emprestimos: state.emprestimos }));

/* ---------- Renderização ---------- */
const openLoan = isbn => state.emprestimos.find(l => l.isbn === isbn && !l.data_devolucao);
const isLate = l => l.devolver_ate && !l.data_devolucao && l.devolver_ate < today();

const splitAuthors = a => String(a || '').split(';').map(x => x.trim()).filter(Boolean);
// Ordem padrão nas páginas de autor e de editora: por autor; sem autor vai para o fim; depois ano e título
const byAuthor = (a, b) => {
  const aa = String(a.autores || '').trim(), ab = String(b.autores || '').trim();
  return (!aa - !ab) || aa.localeCompare(ab, 'pt-BR', { sensitivity: 'base' })
    || String(a.ano || '9999').localeCompare(String(b.ano || '9999'))
    || String(a.titulo || '').localeCompare(String(b.titulo || ''), 'pt-BR');
};
const filterState = () => JSON.parse(localStorage.getItem('livros.filtros') || '{}');
/* Texto todo em CAIXA ALTA vira minúsculas com inicial maiúscula. */
const LOWER_WORDS = new Set(['a', 'o', 'as', 'os', 'e', 'é', 'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'nas', 'nos', 'um', 'uma', 'por', 'para', 'com', 'sem', 'ao', 'aos', 'à', 'às', 'pela', 'pelo', 'pelas', 'pelos', 'ou', 'que', 'se', 'sob', 'sobre', 'entre', 'the', 'of', 'and', 'in', 'on', 'to', 'for', 'y', 'del', 'la', 'le', 'van', 'von']);
const ROMAN = /^(?=[IVXLC])M*(C[MD]|D?C{0,3})(X[CL]|L?X{0,3})(I[XV]|V?I{0,3})$/;
const isAllCaps = s => { const l = s.replace(/[^\p{L}]/gu, ''); return l.length >= 4 && l === l.toUpperCase() && l !== l.toLowerCase(); };
const capWord = w => w.replace(/^(\P{L}*)(\p{L})/u, (_, p, c) => p + c.toUpperCase());
function titleCase(s) {
  let first = true;
  return s.replace(/[^\s;:—–\-\/]+|[;:—–\-\/]/g, w => {
    if (/^[;:—–\-\/]$/.test(w)) { first = true; return w; }
    const out = ROMAN.test(w.replace(/[.,]/g, '')) ? w : (!first && LOWER_WORDS.has(w.toLowerCase().replace(/[.,]/g, ''))) ? w.toLowerCase() : capWord(w.toLowerCase());
    first = false; return out;
  });
}
const sentenceCase = s => s.toLowerCase().replace(/(^\s*\P{L}*\p{L}|[.!?]\s+\P{L}*\p{L})/gu, m => m.toUpperCase());
const TITLE_FIELDS = new Set(['titulo', 'subtitulo', 'autores', 'editora', 'obra', 'genero', 'localizacao', 'assuntos', 'dono']);
const TEXT_FIELDS = new Set(['sinopse', 'notas']);
function fixCaps(field, v) {
  if (!v || typeof v !== 'string' || !isAllCaps(v)) return v;
  return TITLE_FIELDS.has(field) ? titleCase(v) : TEXT_FIELDS.has(field) ? sentenceCase(v) : v;
}
const fixBookCaps = b => { for (const k of [...TITLE_FIELDS, ...TEXT_FIELDS]) if (b[k]) b[k] = fixCaps(k, b[k]); return b; };

const SMALL = new Set(['de', 'da', 'do', 'dos', 'das', 'e', 'y', 'van', 'von', 'del', 'la', 'le']);
// "ASSIS, MACHADO DE" -> "Machado de Assis"
function displayAuthor(a) {
  let s = String(a || '').trim();
  const m = s.match(/^([^,]+),\s*([^,]+)$/); if (m) s = `${m[2]} ${m[1]}`;
  if (s === s.toUpperCase() && /[A-Z]/.test(s))
    s = s.toLowerCase().split(/\s+/).map((w, i) => i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  return s.replace(/\s+/g, ' ');
}
const authorsOf = b => splitAuthors(b.autores).map(displayAuthor);
const initials = s => String(s || '?').split(/\s+/).filter(w => w && !SMALL.has(w.toLowerCase())).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const TONES = ['#6b4f3a', '#4f5d4a', '#5a4a5e', '#7a5b3a', '#3f5560', '#6e4545', '#56523f'];
const tone = s => TONES[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
const coverHtml = b => b.capa
  ? `<span class="cvf"><img src="${esc(b.capa)}" alt="" loading="lazy"></span>`
  : `<div class="ph-cover" style="background:${tone(b.titulo)}">${esc(b.titulo)}</div>`;

/* ---------- v55: capa inteira, na proporção dela, sem as bordas brancas ----------
   A capa nunca é cortada: ela se ajusta dentro do espaço do cartão. Margens brancas
   em volta da imagem (comuns em fotos de lojas e digitalizações) são detectadas
   lendo os pixels num canvas e escondidas. O resultado fica guardado por endereço. */
const TRIM_KEY = 'livros.capaRecorte.v1';
let trimCache = {};
try { trimCache = JSON.parse(localStorage.getItem(TRIM_KEY) || '{}') || {}; } catch { trimCache = {}; }
const trimPending = new Map();
let trimSaveT = 0;
function saveTrimSoon() {
  clearTimeout(trimSaveT);
  trimSaveT = setTimeout(() => {
    const ks = Object.keys(trimCache); // não deixa crescer sem limite
    if (ks.length > 3000) ks.slice(0, ks.length - 3000).forEach(k => delete trimCache[k]);
    try { localStorage.setItem(TRIM_KEY, JSON.stringify(trimCache)); } catch {}
  }, 800);
}
// Devolve [esq, topo, dir, base] em frações da imagem (0 = nada a tirar).
function whiteBorders(im) {
  const k = Math.min(1, 220 / Math.max(im.naturalWidth, im.naturalHeight));
  const w = Math.max(1, Math.round(im.naturalWidth * k)), h = Math.max(1, Math.round(im.naturalHeight * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(im, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data; // dá erro se o site da imagem não permitir a leitura
  const white = (x, y) => { const i = (y * w + x) * 4; return d[i + 3] < 20 || (d[i] > 232 && d[i + 1] > 232 && d[i + 2] > 232); };
  const row = (y, x0, x1) => { let n = 0; for (let x = x0; x < x1; x++) n += white(x, y); return n >= (x1 - x0) * 0.97; };
  const col = (x, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) n += white(x, y); return n >= (y1 - y0) * 0.97; };
  const capH = Math.floor(h * 0.25), capW = Math.floor(w * 0.25);
  let t = 0, b = 0, l = 0, r = 0;
  while (t < capH && row(t, 0, w)) t++;
  while (b < capH && row(h - 1 - b, 0, w)) b++;
  while (l < capW && col(l, t, h - b)) l++;
  while (r < capW && col(w - 1 - r, t, h - b)) r++;
  // Chegou no limite: é uma capa clara, não uma borda. Não mexe.
  if (t >= capH || b >= capH || l >= capW || r >= capW) return [0, 0, 0, 0];
  // Tira 1 pixel a mais onde havia borda, para sumir com a franja clara.
  const f = (n, s) => n >= Math.max(2, s * 0.012) ? Math.min(n + 1, s * 0.25) / s : 0;
  const out = [f(l, w), f(t, h), f(r, w), f(b, h)];
  if ((1 - out[0] - out[2]) * (1 - out[1] - out[3]) < 0.6) return [0, 0, 0, 0];
  return out.map(v => Math.round(v * 1000) / 1000);
}
function readBorders(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.crossOrigin = 'anonymous'; im.referrerPolicy = 'no-referrer';
    im.onload = () => { try { res(whiteBorders(im)); } catch (e) { rej(e); } };
    im.onerror = rej; im.src = src;
  });
}
function coverTrim(url) {
  if (trimPending.has(url)) return trimPending.get(url);
  const local = /^(data|blob):/.test(url);
  const p = (async () => {
    // Primeiro direto; se o site não deixar ler os pixels, por um serviço público de imagens.
    const tries = local ? [url] : [url, 'https://wsrv.nl/?w=300&url=' + encodeURIComponent(url)];
    for (const u of tries) {
      try { const t = await readBorders(u); if (!local) { trimCache[url] = t.some(Boolean) ? t : 0; saveTrimSoon(); } return t; }
      catch { /* tenta o próximo */ }
    }
    return null;
  })();
  trimPending.set(url, p);
  return p;
}
function applyCoverFit(img, t) {
  const box = img.parentElement, slot = box && box.parentElement;
  if (!slot || !img.naturalWidth || !img.naturalHeight) return;
  const [l, tp, r, b] = Array.isArray(t) ? t : [0, 0, 0, 0];
  const iw = 1 - l - r, ih = 1 - tp - b;
  const ar = (img.naturalWidth * iw) / (img.naturalHeight * ih); // largura/altura da capa sem bordas
  Object.assign(img.style, { width: 100 / iw + '%', height: 100 / ih + '%', left: -100 * l / iw + '%', top: -100 * tp / ih + '%' });
  box.classList.add('fit');
  const flip = slot.closest('.flip');
  if (flip && slot.classList.contains('face')) { // capa grande: o livro inteiro toma a forma da capa
    flip.style.setProperty('--ar', Math.min(1.4, Math.max(0.45, ar)).toFixed(4));
    box.style.width = box.style.height = '';
    return;
  }
  // v56: o espaço da capa toma a forma da capa, ficando rente a ela (sem faixas em volta).
  slot.style.aspectRatio = Math.min(1.4, Math.max(0.45, ar)).toFixed(4);
  box.style.width = box.style.height = '';
}
function fitCover(img) {
  const url = img.getAttribute('src') || '';
  if (!url) return;
  const known = trimCache[url];
  applyCoverFit(img, known);
  if (known === undefined) coverTrim(url).then(t => { if (t && img.isConnected && img.getAttribute('src') === url) applyCoverFit(img, t); });
}
document.addEventListener('load', e => {
  const img = e.target;
  if (img && img.tagName === 'IMG' && img.parentElement && img.parentElement.classList.contains('cvf')) fitCover(img);
}, true);

/* ---------- Obras em volumes ---------- */
const isVol = b => !!(b && String(b.obra || '').trim());
const workKey = b => norm(b.obra);
const volNum = b => parseInt(b.volume, 10) || 0;
const workVolumes = b => state.livros.filter(x => isVol(x) && workKey(x) === workKey(b)).sort((a, c) => volNum(a) - volNum(c));
function workTotal(b) { const vs = workVolumes(b); return Math.max(vs.length, ...vs.map(x => parseInt(x.volumes, 10) || 0), volNum(b)); }
// boxes = true: o box e os livros dele viram um card só (o do box).
function collapseWorks(list, boxes = false) {
  const seen = new Map(), out = [];
  for (const b of list) {
    const bx = boxes ? (isBox(b) ? b : boxOf(b)) : null;
    if (bx) { const k = 'box:' + bx.isbn; if (!seen.has(k)) { seen.set(k, out.length); out.push(bx); } continue; }
    if (!isVol(b)) { out.push(b); continue; }
    const k = workKey(b);
    if (seen.has(k)) { const i = seen.get(k); if (volNum(b) < volNum(out[i])) out[i] = b; continue; }
    seen.set(k, out.length); out.push(b);
  }
  return out;
}
/* ---------- Box (caixa com vários livros, com ISBN próprio) ---------- */
// Na planilha: o próprio box tem na coluna box o seu próprio ISBN, e em volumes a quantidade de livros.
// Cada livro do box tem na coluna box o ISBN do box. Um livro do box também pode ser volume de uma obra.
const isBox = b => !!(b && String(b.box || '').trim() && String(b.box).trim() === String(b.isbn));
const inBox = b => !!(b && String(b.box || '').trim() && String(b.box).trim() !== String(b.isbn));
const boxById = id => state.livros.find(x => String(x.isbn) === String(id) && isBox(x));
const boxOf = b => inBox(b) ? boxById(String(b.box).trim()) : null;
const allBoxes = () => state.livros.filter(isBox).sort((a, c) => String(a.titulo).localeCompare(String(c.titulo), 'pt-BR'));
function boxItems(bx) {
  const pos = new Map(state.livros.map((b, i) => [b, i]));
  return state.livros.filter(x => inBox(x) && String(x.box).trim() === String(bx.isbn))
    .sort((a, c) => (volNum(a) - volNum(c)) || pos.get(a) - pos.get(c));
}
const boxTotal = bx => Math.max(parseInt(bx.volumes, 10) || 0, boxItems(bx).length);
let pendingBox = null;   // ISBN do box em que os próximos livros adicionados vão entrar
let boxCtx = null;
let serverHasBox = null;
let serverHasPego = null;
let pendingPego = false;   // o próximo livro adicionado é um livro pego emprestado
let pendingVol = null;   // obra/volume a aplicar no próximo livro adicionado
let serverHasObra = null;
let serverHasCdd = null;
let serverUser = null;
// Empréstimos são da biblioteca toda (iguais para todos); "por" só diz quem registrou.
const myLoan = l => !l.por || norm(l.por) === norm(myName());
function showWho() {
  const nm = myName();
  $('#hello .av').textContent = nm.slice(0, 1).toUpperCase();
  $('#hello').setAttribute('aria-label', `Usuário: ${nm} (trocar nas configurações)`); $('#hello').title = nm;
  const el = $('#who'); if (!el) return;
  el.textContent = `Usando como ${myName()}` + (serverUser ? '' : serverUser === '' ? ' (chave geral)' : '');
}

function bookCard(b, opts = {}) {
  const l = openLoan(b.isbn);
  // Marcas de status: círculos com os ícones (Já li em verde)
  const mk = (cls, ic, label) => `<span class="mk ${cls}" title="${esc(label)}" role="img" aria-label="${esc(label)}"><svg><use href="#${ic}"/></svg></span>`;
  const marks = [];
  if (readByMe(b)) marks.push(mk('read', 'i-read', 'Já li'));
  if (opts.tags !== false) {
    if (readingByMe(b)) marks.push(mk('', 'i-reading', 'Lendo'));
    if (wantByMe(b)) marks.push(mk('', 'i-want', 'Quero ler'));
  }
  if (l) marks.push(mk(isLate(l) ? 'late' : '', 'i-lent', `Emprestado a ${l.pessoa}${isLate(l) ? ' (atrasado)' : ''}`));
  const bx = isBox(b), vol = !bx && isVol(b);
  const first = bx ? (b.capa ? b : boxItems(b).find(x => x.capa) || b) : vol ? (workVolumes(b).find(x => x.capa) || b) : b;
  const badge = bx ? `<span class="vol box"><svg><use href="#i-box"/></svg>Box · ${boxTotal(b)}</span>` : vol ? `<span class="vol">${workTotal(b)} vol.</span>` : '';
  return `<article class="bk" data-isbn="${esc(b.isbn)}" tabindex="0" style="--mk:${marks.length}">
    <div class="cv">${coverHtml(first)}${badge}</div>
    <div class="t">${esc(vol ? b.obra : b.titulo)}</div>
    <div class="a">${esc(authorsOf(b).join(', '))}</div>
    <div class="e">${esc(b.editora)}</div>
    <div class="y">${esc(b.ano)}</div>
    ${marks.length ? `<div class="marks">${marks.join('')}</div>` : ''}
  </article>`;
}

function fillSelect(sel, values, label) {
  const cur = sel.value || filterState()[sel.id] || '';
  const uniq = [...new Set(values.map(v => String(v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  sel.innerHTML = `<option value="">${label}</option>` + uniq.map(v => `<option>${esc(v)}</option>`).join('') +
    (values.some(v => !String(v || '').trim()) ? '<option value="__vazio">(sem informação)</option>' : '');
  sel.value = [...sel.options].some(o => o.value === cur) ? cur : '';
}

const SHELVES = { lidos: 'Já li', lendo: 'Lendo', quero: 'Quero ler', emprestimos: 'Emprestados' };
let homeShelf = localStorage.getItem('livros.home') || 'lendo';
const HOME_MAX = 6;
function setShelf(k) {
  homeShelf = k; localStorage.setItem('livros.home', k);
  document.querySelectorAll('.seg [data-shelf]').forEach(t => {
    const on = t.dataset.shelf === k; t.classList.toggle('active', on); t.setAttribute('aria-selected', on);
  });
}
function fitPager() {
  const pg = $('#home-pager'), cur = pg.querySelector(`[data-page="${homeShelf}"]`);
  if (cur) pg.style.height = cur.scrollHeight + 'px';
}
function syncPager(smooth) {
  const pg = $('#home-pager'), i = Object.keys(SHELVES).indexOf(homeShelf);
  if (pg.clientWidth) pg.scrollTo({ left: i * pg.clientWidth, behavior: smooth ? 'smooth' : 'instant' });
  fitPager();
}
if (!SHELVES[homeShelf]) homeShelf = 'lendo';
function groups(keyFn) {
  const m = new Map();
  for (const b of state.livros) if (!isBox(b)) for (const name of keyFn(b)) {
    const k = norm(name); if (!k) continue;
    if (!m.has(k)) m.set(k, { name, books: [] });
    m.get(k).books.push(b);
  }
  return [...m.values()].sort((a, b) => b.books.length - a.books.length || a.name.localeCompare(b.name, 'pt-BR'));
}
const authorGroups = () => groups(authorsOf);
const DONO_PADRAO = 'Marina';
const publisherGroups = () => groups(b => b.editora && !/^n[ãa]o definid/i.test(String(b.editora).trim()) ? [String(b.editora).trim()] : []);
const genreGroups = () => groups(b => b.genero ? [String(b.genero).trim()] : []);

// Livros de box não se juntam com outros volumes: cada um vira um card.
const wantList = list => { const solo = new Set(list.filter(inBox)); const c = new Set(collapseWorks(list.filter(b => !solo.has(b)))); return list.filter(b => solo.has(b) || c.has(b)); };
function renderHome() {
  const L = state.livros;
  const reading = L.filter(readingByMe).sort((a, b) => (myReadDate(b) || '').localeCompare(myReadDate(a) || ''));
  // Quero ler: o box não entra; só os livros dele marcados como quero ler, cada um contando como um livro.
  const want = L.filter(b => !isBox(b) && wantByMe(b)).sort((a, b) => (myReadDate(b) || '').localeCompare(myReadDate(a) || ''));
  const read = L.filter(readByMe).sort((a, b) => (myReadDate(b) || '').localeCompare(myReadDate(a) || ''));
  document.querySelectorAll('.seg [data-shelf]').forEach(t => {
    const on = t.dataset.shelf === homeShelf; t.classList.toggle('active', on); t.setAttribute('aria-selected', on);
    const sh = SHELVES[t.dataset.shelf], n = { lendo: collapseWorks(reading), quero: wantList(want), lidos: collapseWorks(read), emprestimos: [...state.emprestimos.filter(l => !l.data_devolucao), ...state.pegos.filter(b => !pegoDevolvido(b))] }[t.dataset.shelf].length;
    t.innerHTML = `<svg><use href="#${t.dataset.ic}"/></svg><span class="lbl">${sh}</span>`; t.title = `${sh}: ${n}`;
  });
  const lists = { lendo: collapseWorks(reading), quero: wantList(want), lidos: collapseWorks(read) };
  const EMPTY = { lendo: 'Nenhum livro em leitura. Abra um livro e toque em "Lendo".',
    quero: 'Sua lista de leitura está vazia. Abra um livro e toque em "Quero ler".', lidos: 'Nenhum livro marcado como lido ainda.' };
  document.querySelectorAll('#home-pager [data-page]').forEach(pg => {
    const k = pg.dataset.page, list = lists[k];
    if (!list) return;
    pg.innerHTML = list.length
      ? `<div class="grid3">${list.slice(0, HOME_MAX).map(b => bookCard(b, { tags: false })).join('')}</div>` +
        (list.length > HOME_MAX ? `<button type="button" class="see-all" data-all="${k}">Ver todos os ${list.length}</button>` : '')
      : `<p class="empty">${!L.length ? 'Seu catálogo está vazio. Toque no + para adicionar o primeiro livro.' : EMPTY[k]}</p>`;
  });
  syncPager(false);
  const A = authorGroups(), P = publisherGroups(), G = genreGroups();
  $('#n-autores').textContent = A.length ? A.length : '';
  $('#n-editoras').textContent = P.length ? P.length : '';
  $('#n-generos').textContent = G.length ? G.length : '';
  $('#home-authors').innerHTML = A.length ? A.map(a => personHtml('autor', a)).join('') : '<p class="empty">Os autores aparecem aqui.</p>';
  $('#home-publishers').innerHTML = P.length ? P.map(p => personHtml('editora', p)).join('') : '<p class="empty">As editoras aparecem aqui.</p>';
  $('#home-genres').innerHTML = G.length ? G.map(g => personHtml('genero', g)).join('') : '<p class="empty">Preencha o gênero dos livros para vê-los aqui.</p>';
  observePhotos();
}
function circleInner(kind, g) {
  const cu = customImg(kind, g.name);
  if (cu) return `<img${kind === 'editora' ? ' class="logo"' : ''} src="${esc(cu)}" alt="" loading="lazy">`;
  if (kind === 'editora') {
    const lg = logoCache()[norm(g.name)];
    if (lg && lg.u) return `<img class="logo" src="${esc(lg.u)}" alt="" loading="lazy">`;
  }
  if (kind !== 'autor') {
    const withCover = g.books.find(b => b.capa);
    return withCover ? `<img src="${esc(withCover.capa)}" alt="" loading="lazy">` : esc(initials(g.name));
  }
  const p = photoCache()[norm(g.name)];
  return p && p.u ? `<img src="${esc(p.u)}" alt="" loading="lazy">` : esc(initials(g.name));
}
function circleAttrs(kind, name) {
  const cu = customImg(kind, name);
  const logo = kind === 'editora' && (cu || logoCache()[norm(name)]?.u);
  return `class="circle${logo ? ' has-logo' : ''}"` +
    (kind === 'autor' ? (cu ? '' : ` data-photo="${esc(name)}"`) : ` style="background:${tone(name)};color:#f6efe0"`) +
    (kind === 'editora' && !cu ? ` data-logo="${esc(name)}"` : '');
}
function personHtml(kind, g) {
  return `<a class="person" href="#${kind}/${encodeURIComponent(g.name)}">
    <div ${circleAttrs(kind, g.name)}>${circleInner(kind, g)}</div>
    <span>${esc(g.name)}</span><small>${g.books.length} ${g.books.length === 1 ? 'livro' : 'livros'}</small></a>`;
}

function renderShelf() {
  const r = route(); if (r.view !== 'shelf') return;
  const kind = r.kind, key = norm(r.name);
  const g = ({ autor: authorGroups, editora: publisherGroups, genero: genreGroups }[kind]()).find(x => norm(x.name) === key) || { name: r.name, books: [] };
  $('#title').textContent = { autor: 'Autor', editora: 'Editora', genero: 'Gênero' }[kind];
  $('#shelf-name').textContent = g.name;
  $('#shelf-count').textContent = `${g.books.length} ${g.books.length === 1 ? 'livro' : 'livros'} no seu acervo`;
  const old = $('#shelf-pic'), tmp = document.createElement('div');
  tmp.innerHTML = `<button type="button" id="shelf-pic" ${circleAttrs(kind, g.name).replace('class="circle', 'class="circle big')} aria-label="Trocar imagem">${circleInner(kind, g)}</button>`;
  const pic = tmp.firstElementChild; old.replaceWith(pic);
  pic.onclick = () => openImgPicker(kind, g.name);
  const desc = kind === 'autor' ? photoCache()[key]?.d : '';
  $('#shelf-desc').textContent = desc || '';
  $('#shelf-author').classList.toggle('hidden', kind !== 'autor');
  $('#shelf-pub-edit').classList.toggle('hidden', kind !== 'editora');
  if (kind === 'autor') {
    const bio = authorBio(g.name);
    $('#shelf-bio').textContent = bio; $('#shelf-bio').classList.toggle('hidden', !bio);
    $('#shelf-genres').innerHTML = genreChips(authorGenres(g.name, g.books));
    if (!bio) queueBio(g.name);
  }
  const books = [...g.books].sort(byAuthor);
  $('#shelf-list').innerHTML = collapseWorks(books).map(b => bookCard(b)).join('') || '<p class="empty">Nenhum livro.</p>';
  observePhotos();
}

function render() {
  const L = state.livros;
  fillSelect($('#f-autor'), L.flatMap(b => splitAuthors(b.autores).length ? splitAuthors(b.autores) : ['']), 'Todos');
  fillSelect($('#f-genero'), L.map(b => b.genero), 'Todos');
  fillSelect($('#f-local'), L.map(b => b.localizacao), 'Todas');
  fillSelect($('#f-dono'), L.map(b => b.dono), 'Todos');
  const fs = filterState();
  if (!$('#f-status').dataset.init) { $('#f-status').value = fs['f-status'] || ''; $('#f-sort').value = fs['f-sort'] || 'titulo'; $('#f-status').dataset.init = 1; }
  const dir = fs.dir === 'desc' ? -1 : 1;
  $('#f-dir').textContent = dir === 1 ? 'Ordem crescente' : 'Ordem decrescente';

  const q = norm($('#search').value);
  const fa = $('#f-autor').value, fg = $('#f-genero').value, fl = $('#f-local').value,
        fd = $('#f-dono').value, st = $('#f-status').value, sortBy = $('#f-sort').value || 'titulo';
  const fr = +$('#f-recent').value || 0, since = fr ? new Date(Date.now() - (fr - 1) * 864e5 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '';
  const pos = new Map(L.map((b, i) => [b, i])); // ordem das linhas na planilha = ordem em que foram cadastrados
  const match = (val, f) => !f || (f === '__vazio' ? !String(val || '').trim() : String(val || '').trim() === f);
  const list = L.filter(b =>
      (!q || norm([b.titulo, b.subtitulo, b.autores, authorsOf(b).join(' '), b.editora, b.isbn, cddOf(b), b.assuntos, b.genero, b.localizacao, b.dono, b.leituras, b.obra, boxOf(b)?.titulo].join(' ')).includes(q)) &&
      (!fa || (fa === '__vazio' ? !splitAuthors(b.autores).length : splitAuthors(b.autores).includes(fa))) &&
      match(b.genero, fg) && match(b.localizacao, fl) && match(b.dono, fd) &&
      (!since || regDate(b) >= since) &&
      (!st || !isBox(b)) &&
      (!st || (st === 'lido' && readByMe(b)) || (st === 'lendo' && readingByMe(b)) || (st === 'quero' && wantByMe(b)) || (st === 'naolido' && !readByMe(b)) ||
              (st === 'emprestado' && openLoan(b.isbn)) || (st === 'disponivel' && !openLoan(b.isbn))))
    .sort((a, b) => {
      if (since) return regDate(b).localeCompare(regDate(a)) || pos.get(b) - pos.get(a);   // mais recentes primeiro
      if (sortBy === 'cadastrado_em') { // por data e, no mesmo dia, pela ordem da planilha; sem data vai para o fim
        const da = regDate(a), db = regDate(b);
        if (!da && db) return 1; if (da && !db) return -1;
        return (da.localeCompare(db) || pos.get(a) - pos.get(b)) * dir;
      }
      const va = String(a[sortBy] || ''), vb = String(b[sortBy] || '');
      if (!va && vb) return 1; if (va && !vb) return -1;   // vazios no fim
      const c = sortBy === 'ano' ? (+va || 0) - (+vb || 0) : va.localeCompare(vb, 'pt-BR', { sensitivity: 'base' });
      return (c || (a.titulo || '').localeCompare(b.titulo || '', 'pt-BR')) * dir;
    });
  const nf = [fa, fg, fl, fd, st, fr].filter(Boolean).length;
  $('#filter-count').textContent = nf; $('#filter-count').classList.toggle('hidden', !nf);
  // Sem texto na busca, o box aparece como um card só; buscando, os livros do box aparecem um a um.
  // Filtrando por status de leitura, o box não entra: só os livros dele com aquele status, cada um num card.
  const shown = st ? wantList(list) : collapseWorks(list, !q);
  $('#list-count').textContent = `${shown.length} de ${(st ? wantList(L.filter(b => !isBox(b))) : collapseWorks(L, !q)).length} livros`;
  const grp = $('#f-group').value;
  if (grp) {
    const groups = new Map();
    for (const b of shown) { const k = String(b[grp] || '').trim(); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
    const keys = [...groups.keys()].sort((a, b) => !a - !b || a.localeCompare(b, 'pt-BR', { numeric: true }));
    $('#book-list').innerHTML = keys.map(k => `<h3 class="grp"><span>${esc(k || 'Sem informação')}</span><small>${groups.get(k).length}</small></h3>` +
      groups.get(k).map(b => bookCard(b)).join('')).join('');
  } else
  $('#book-list').innerHTML = shown.map(b => bookCard(b)).join('');
  listShown = shown;
  if (selecting) markSelection();

  const showAll = $('#show-returned').checked;
  const loans = state.emprestimos.filter(l => showAll || !l.data_devolucao)
    .sort((a, b) => (b.data_emprestimo || '').localeCompare(a.data_emprestimo || ''));
  const byIsbn = isbn => state.livros.find(b => b.isbn === isbn) || {};
  $('#loan-list').innerHTML = loans.length ? '<div class="grid3">' + loans.map(l => {
    const b = byIsbn(l.isbn);
    return `<article class="bk loan" data-isbn="${esc(l.isbn)}" tabindex="0">
      <div class="cv">${coverHtml({ ...b, titulo: l.titulo })}</div>
      <div class="t">${esc(b.titulo || l.titulo)}</div>
      <div class="a">Para ${esc(l.pessoa)}${l.por && !myLoan(l) ? ' · por ' + esc(l.por) : ''}</div>
      <div class="e">Desde ${fmtDate(l.data_emprestimo)}</div>
      ${l.data_devolucao ? `<div class="y">Devolvido em ${fmtDate(l.data_devolucao)}</div>`
        : `<div class="y${isLate(l) ? ' late' : ''}">${l.devolver_ate ? (isLate(l) ? 'Atrasado · ' : 'Até ') + fmtDate(l.devolver_ate) : 'Sem prazo'}</div>
           <button type="button" class="ret" data-return="${esc(l.id)}">Marcar devolução</button>`}
    </article>`;
  }).join('') + '</div>' : '<p class="empty">Nenhum livro emprestado a outras pessoas.</p>';
  const pegos = state.pegos.filter(b => showAll || !pegoDevolvido(b))
    .sort((a, b) => !!pegoDevolvido(a) - !!pegoDevolvido(b) || (b.cadastrado_em || '').localeCompare(a.cadastrado_em || ''));
  $('#pego-list').innerHTML = pegos.length ? '<div class="grid3">' + pegos.map(b => `<article class="bk loan" data-isbn="${esc(b.isbn)}" tabindex="0">
      <div class="cv">${coverHtml(b)}</div>
      <div class="t">${esc(b.titulo)}</div>
      <div class="a">De ${esc(b.dono || '?')}</div>
      <div class="e">Com ${esc(pegoQuem(b))}${b.cadastrado_em ? ' · desde ' + fmtDate(b.cadastrado_em) : ''}</div>
      ${pegoDevolvido(b) ? `<div class="y">Devolvido em ${fmtDate(pegoDevolvido(b))}</div>`
        : `<button type="button" class="ret" data-devolver="${esc(b.isbn)}">Devolvi ao dono</button>`}
    </article>`).join('') + '</div>' : '<p class="empty">Nenhum livro pego emprestado.</p>';
  renderHome();
  renderShelf();
  renderAuthors();
  renderPublishers();
  renderGenres();
  if (route().view === 'authorEdit' && aeName) aePicHtml();
  if (route().view === 'pubEdit' && peName) pePicHtml();
}

/* ---------- Fotos dos autores (Wikipedia e Open Library) ---------- */
const PHOTO_KEY = 'livros.fotos';
let _photos = null;
const photoCache = () => _photos || (_photos = JSON.parse(localStorage.getItem(PHOTO_KEY) || '{}'));
const savePhotos = () => { try { localStorage.setItem(PHOTO_KEY, JSON.stringify(_photos)); } catch { } };
const WRITER = /escrit|autor|author|writer|poet|romanc|novel|jornalist|journalist|cronist|contist|dramaturg|playwright|ensaist|essayist|filosof|philosoph|historiad|historian|teolog|theolog|quadrinh|cartun|cartoon|ilustrad|illustrat|psicolog|psycholog|psicanal|psychoanal|sociolog|antropolog|anthropolog|economist|cientista|scientist|professor|academic|biograf|biograph|educador|educator|critic|tradutor|translator|roteirist|screenwriter|politic|medic|physician|padre|priest|jurist|humorist|comedian|music|cantor|singer|compositor|composer|chef|cozinheir|pastor|monge|monk|rabin|rabbi|lama|ativist|activist|empresari|businessm|youtuber|apresentador|presenter|psiquiatr|psychiatr|neurocient|neuroscien|matematic|mathematic|fisic|physicist|astronom|biolog|cineasta|filmmaker|artista|artist|fotograf|photograph|santo|saint|papa|pope|crist|christian|spiritual|espirit|medium|monja|nun|cardeal|cardinal|bispo|bishop/;
const lastName = n => norm(n).split(/\s+/).filter(w => w.length > 2 && !SMALL.has(w)).pop() || norm(n);

async function wikiPhoto(name, lang) {
  const u = `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&redirects=1&generator=search` +
    `&gsrsearch=${encodeURIComponent(name)}&gsrlimit=4&prop=pageimages|description&piprop=thumbnail&pithumbsize=240`;
  const d = await getJson(u);
  const pages = Object.values(d?.query?.pages || {}).sort((a, b) => a.index - b.index);
  const ln = lastName(name);
  for (const p of pages) {
    if (!p.thumbnail || !norm(p.title).includes(ln)) continue;
    if (!WRITER.test(norm(p.description || ''))) continue;
    return { u: p.thumbnail.source, d: p.description || '' };
  }
  return null;
}
async function olPhoto(name) {
  const d = await getJson(`https://openlibrary.org/search/authors.json?q=${encodeURIComponent(name)}&limit=1`);
  const a = d?.docs?.[0];
  if (!a || !norm(a.name).includes(lastName(name))) return null;
  const u = `https://covers.openlibrary.org/a/olid/${a.key}-M.jpg?default=false`;
  return (await imageExists(u)) ? { u, d: '' } : null;
}
async function findPhoto(name) {
  return await wikiPhoto(name, 'pt') || await wikiPhoto(name, 'en') || await olPhoto(name);
}
const photoQueue = []; let photoBusy = false;
function queuePhoto(name) {
  const k = norm(name), c = photoCache()[k];
  if (c && (c.u || Date.now() - c.t < 7 * 864e5)) return;
  if (!photoQueue.includes(name)) photoQueue.push(name);
  runPhotos();
}
async function runPhotos() {
  if (photoBusy) return; photoBusy = true;
  while (photoQueue.length) {
    const name = photoQueue.shift();
    let r = null; try { r = await findPhoto(name); } catch { }
    photoCache()[norm(name)] = { u: r?.u || '', d: r?.d || '', t: Date.now() }; savePhotos();
    if (r?.u) document.querySelectorAll('[data-photo]').forEach(el => {
      if (norm(el.dataset.photo) === norm(name)) el.innerHTML = `<img src="${esc(r.u)}" alt="">`;
    });
    if (r?.d && route().view === 'shelf' && norm(route().name) === norm(name)) $('#shelf-desc').textContent = r.d;
  }
  photoBusy = false;
}
const photoObs = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
  if (e.isIntersecting) { photoObs.unobserve(e.target); if (e.target.dataset.photo) queuePhoto(e.target.dataset.photo); }
}), { rootMargin: '0px 200px' }) : null;
function observePhotos() {
  observeLogos();
  document.querySelectorAll('[data-photo]').forEach(el => {
    if (el.querySelector('img') || el.dataset.obs) return;
    el.dataset.obs = 1;
    if (photoObs) photoObs.observe(el); else queuePhoto(el.dataset.photo);
  });
}

/* ---------- Logos das editoras (Wikidata, com ícone do site como reserva) ---------- */
const LOGO_KEY = 'livros.logos';
let _logos = null;
const logoCache = () => _logos || (_logos = JSON.parse(localStorage.getItem(LOGO_KEY) || '{}'));
const saveLogos = () => { try { localStorage.setItem(LOGO_KEY, JSON.stringify(_logos)); } catch { } };
const PUBLISHER = /editora|editorial|publish|imprint|selo|livros|book|edicoes|edições|grupo editorial/;
const WD = 'https://www.wikidata.org/w/api.php?format=json&origin=*';
const claimStr = (e, p) => e?.claims?.[p]?.[0]?.mainsnak?.datavalue?.value;
async function wikidataLogo(q) {
  const s = await getJson(`${WD}&action=wbsearchentities&language=pt&uselang=pt&limit=6&search=${encodeURIComponent(q)}`);
  const ids = (s?.search || []).map(x => x.id); if (!ids.length) return null;
  const d = await getJson(`${WD}&action=wbgetentities&props=claims|descriptions&languages=pt|en&ids=${ids.join('|')}`);
  const key = norm(q).replace(/\b(editora|editorial|livros)\b/g, '').trim();
  for (const id of ids) {
    const e = d?.entities?.[id]; if (!e) continue;
    const desc = norm([e.descriptions?.pt?.value, e.descriptions?.en?.value].join(' '));
    const label = norm((s.search.find(x => x.id === id) || {}).label || '');
    if (!PUBLISHER.test(desc) || (key && !label.includes(key.split(' ')[0]))) continue;
    const logo = claimStr(e, 'P154');
    if (logo) return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(logo.replace(/ /g, '_'))}?width=240`;
    const site = claimStr(e, 'P856');
    if (site) { try { const u = `https://icons.duckduckgo.com/ip3/${new URL(site).hostname}.ico`; if (await imageExists(u)) return u; } catch { } }
  }
  return null;
}
async function findLogo(name) {
  const base = String(name).replace(/^\s*editora\s+|\s+editora\s*$/i, '').trim();
  const tries = [...new Set([name, base, base + ' editora'])];
  for (const t of tries) { const u = await wikidataLogo(t); if (u && await imageExists(u)) return u; }
  return null;
}
const logoQueue = []; let logoBusy = false;
function queueLogo(name) {
  const c = logoCache()[norm(name)];
  if (c && (c.u || Date.now() - c.t < 7 * 864e5)) return;
  if (!logoQueue.includes(name)) logoQueue.push(name);
  runLogos();
}
async function runLogos() {
  if (logoBusy) return; logoBusy = true;
  while (logoQueue.length) {
    const name = logoQueue.shift();
    let u = null; try { u = await findLogo(name); } catch { }
    logoCache()[norm(name)] = { u: u || '', t: Date.now() }; saveLogos();
    if (u) document.querySelectorAll('[data-logo]').forEach(el => {
      if (norm(el.dataset.logo) !== norm(name)) return;
      el.classList.add('has-logo'); el.innerHTML = `<img class="logo" src="${esc(u)}" alt="">`;
    });
  }
  logoBusy = false;
}
const logoObs = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
  if (e.isIntersecting) { logoObs.unobserve(e.target); if (e.target.dataset.logo) queueLogo(e.target.dataset.logo); }
}), { rootMargin: '0px 200px' }) : null;
function observeLogos() {
  document.querySelectorAll('[data-logo]').forEach(el => {
    if (el.classList.contains('has-logo') || el.dataset.obs) return;
    el.dataset.obs = 1;
    if (logoObs) logoObs.observe(el); else queueLogo(el.dataset.logo);
  });
}

/* ---------- Imagens escolhidas à mão (autor, editora, gênero) ---------- */
const IMG_KEY = 'livros.imagens';
let _imgs = null; // { 'editora:nome': { tipo, nome, url, pend } }
const imgStore = () => _imgs || (_imgs = JSON.parse(localStorage.getItem(IMG_KEY) || '{}'));
const saveImgStore = () => { try { localStorage.setItem(IMG_KEY, JSON.stringify(_imgs)); } catch { } };
const imgKey = (kind, name) => kind + ':' + norm(name);
const customImg = (kind, name) => imgStore()[imgKey(kind, name)]?.url || '';
let imgServer = null; // null = desconhecido, false = script antigo, true = ok
function syncImages(list) {
  if (!Array.isArray(list)) { imgServer = false; return; }
  imgServer = true;
  const st = imgStore(), pend = Object.values(st).filter(x => x.pend);
  _imgs = {};
  for (const x of list) if (x.url) _imgs[imgKey(x.tipo, x.nome)] = { tipo: x.tipo, nome: x.nome, url: x.url };
  for (const x of pend) { _imgs[imgKey(x.tipo, x.nome)] = x; pushImage(x); }
  for (const k in _imgs) if (!_imgs[k].url) delete _imgs[k];
  saveImgStore();
}
async function pushImage(x) {
  try {
    await api('saveImage', { imagem: { tipo: x.tipo, nome: x.nome, url: x.url } });
    const cur = imgStore()[imgKey(x.tipo, x.nome)]; if (cur) delete cur.pend; saveImgStore();
    imgServer = true; return true;
  } catch (e) {
    if (/desconhecida/i.test(e.message)) imgServer = false;
    return false;
  }
}
async function setCustomImg(kind, name, url) {
  const x = { tipo: kind, nome: name, url, pend: true };
  imgStore()[imgKey(kind, name)] = x; saveImgStore();
  render();
  const ok = await pushImage(x);
  if (!url) { delete imgStore()[imgKey(kind, name)]; saveImgStore(); }
  toast(ok ? (url ? 'Imagem salva na planilha' : 'Imagem automática restaurada')
    : imgServer === false ? '⚠️ Salva só neste aparelho. Atualize o script da planilha para valer em todos.' : '⚠️ Salva neste aparelho; envio à planilha falhou.', ok ? 2500 : 6000);
}

async function searchImages(q, kind) {
  const enc = encodeURIComponent(q), out = [];
  const add = (u, src) => { if (u && !out.some(o => o.u === u)) out.push({ u, src }); };
  const jobs = [
    (async () => { // Wikidata: logo (P154) e imagem (P18) das entidades mais próximas
      const s = await getJson(`${WD}&action=wbsearchentities&language=pt&uselang=pt&limit=5&search=${encodeURIComponent(q.replace(/\s+logo$/i, ''))}`);
      const ids = (s?.search || []).map(x => x.id); if (!ids.length) return;
      const d = await getJson(`${WD}&action=wbgetentities&props=claims&ids=${ids.join('|')}`);
      for (const id of ids) {
        const e = d?.entities?.[id];
        for (const p of ['P154', 'P18', 'P158']) { const f = claimStr(e, p); if (f) add(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(f.replace(/ /g, '_'))}?width=320`, 'Wikidata'); }
        const site = claimStr(e, 'P856');
        if (site) try { const h = new URL(site).hostname; add(`https://www.google.com/s2/favicons?domain=${h}&sz=256`, h); } catch { }
      }
    })(),
    ...['pt', 'en'].map(lang => (async () => {
      const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrsearch=${enc}&gsrlimit=8&prop=pageimages&piprop=thumbnail&pithumbsize=320`);
      Object.values(d?.query?.pages || {}).sort((a, b) => a.index - b.index).forEach(p => p.thumbnail && add(p.thumbnail.source, 'Wikipédia'));
    })()),
    (async () => {
      const d = await getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrsearch=${enc}&gsrlimit=16&prop=imageinfo&iiprop=url&iiurlwidth=320`);
      Object.values(d?.query?.pages || {}).sort((a, b) => a.index - b.index).forEach(p => p.imageinfo?.[0]?.thumburl && add(p.imageinfo[0].thumburl, 'Commons'));
    })(),
    (async () => {
      const d = await getJson(`https://api.openverse.org/v1/images/?q=${enc}&page_size=16`);
      (d?.results || []).forEach(r => add(r.thumbnail || r.url, 'Openverse'));
    })()
  ];
  await Promise.all(jobs.map(j => j.catch(() => { })));
  return out;
}
/* Fotos de autor: só retratos da pessoa certa, do mais confiável para o menos. */
const wdVals = (e, p) => (e?.claims?.[p] || []).map(c => c?.mainsnak?.datavalue?.value).filter(Boolean);
const commonsFile = f => `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(String(f).replace(/ /g, '_'))}?width=320`;
// Todas as palavras do nome (menos "de", "da"…) aparecem no texto?
function nameMatch(name, text) {
  const t = norm(text).replace(/[_\-.,()]/g, ' ');
  const ws = norm(name).split(/\s+/).filter(w => w.length > 1 && !SMALL.has(w));
  const last = ws[ws.length - 1];
  return !!last && t.includes(last) && ws.filter(w => t.includes(w)).length >= Math.min(2, ws.length);
}
const BAD_FILE = /\b(logo|capa|cover|livro|book|assinatura|signature|autograph|map|mapa|tumulo|grave|placa|plaque|stamp|selo|poster|cartaz|\.pdf|\.svg)\b/;
async function searchAuthorImages(name) {
  const enc = encodeURIComponent(name), phrase = encodeURIComponent(`"${name}"`);
  const groups = { wd: [], wp: [], ol: [], cat: [], cs: [], ov: [] };
  const jobs = [
    (async () => { // Wikidata: só pessoas (P31 = Q5), com foto (P18) e categoria no Commons (P373)
      const s = await getJson(`${WD}&action=wbsearchentities&language=pt&uselang=pt&type=item&limit=7&search=${enc}`);
      const ids = (s?.search || []).map(x => x.id); if (!ids.length) return;
      const d = await getJson(`${WD}&action=wbgetentities&props=claims|labels&languages=pt|en&ids=${ids.join('|')}`);
      let cat = '';
      for (const id of ids) {
        const e = d?.entities?.[id];
        if (!wdVals(e, 'P31').some(v => v.id === 'Q5')) continue;
        const label = e?.labels?.pt?.value || e?.labels?.en?.value || '';
        if (!nameMatch(name, label)) continue;
        wdVals(e, 'P18').forEach(f => groups.wd.push(commonsFile(f)));
        if (!cat) cat = wdVals(e, 'P373')[0] || '';
      }
      if (cat) { // Outras fotos da pessoa na categoria dela no Commons
        const c = await getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=categorymembers` +
          `&gcmtitle=${encodeURIComponent('Category:' + cat)}&gcmtype=file&gcmlimit=30&prop=imageinfo&iiprop=url|mime&iiurlwidth=320`);
        Object.values(c?.query?.pages || {}).forEach(p => {
          const i = p.imageinfo?.[0];
          if (i?.thumburl && /jpe?g|png|webp/.test(i.mime || '') && !BAD_FILE.test(norm(p.title))) groups.cat.push(i.thumburl);
        });
      }
    })(),
    ...['pt', 'en'].map(lang => (async () => { // Wikipédia: a página do autor (nome exato ou busca filtrada)
      const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&redirects=1&generator=search` +
        `&gsrsearch=${enc}&gsrlimit=6&prop=pageimages|description&piprop=thumbnail&pithumbsize=320`);
      Object.values(d?.query?.pages || {}).sort((a, b) => a.index - b.index).forEach(p => {
        if (p.thumbnail && nameMatch(name, p.title) && WRITER.test(norm(p.description || ''))) groups.wp.push(p.thumbnail.source);
      });
    })()),
    (async () => { // Open Library: fotos cadastradas do autor
      const s = await getJson(`https://openlibrary.org/search/authors.json?q=${enc}&limit=3`);
      const a = (s?.docs || []).find(x => nameMatch(name, x.name)); if (!a) return;
      const d = await getJson(`https://openlibrary.org/authors/${a.key.replace(/^\/?authors\//, '')}.json`);
      (d?.photos || []).filter(id => id > 0).forEach(id => groups.ol.push(`https://covers.openlibrary.org/a/id/${id}-M.jpg`));
    })(),
    (async () => { // Commons: arquivos com o nome completo no título
      const d = await getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6` +
        `&gsrsearch=${encodeURIComponent(`"${name}" filetype:bitmap`)}&gsrlimit=30&prop=imageinfo&iiprop=url&iiurlwidth=320`);
      Object.values(d?.query?.pages || {}).sort((a, b) => a.index - b.index).forEach(p => {
        if (p.imageinfo?.[0]?.thumburl && nameMatch(name, p.title) && !BAD_FILE.test(norm(p.title))) groups.cs.push(p.imageinfo[0].thumburl);
      });
    })(),
    (async () => { // Openverse: frase exata e nome no título
      const d = await getJson(`https://api.openverse.org/v1/images/?q=${phrase}&page_size=30`);
      (d?.results || []).forEach(r => { if (nameMatch(name, r.title || '') && !BAD_FILE.test(norm(r.title || ''))) groups.ov.push(r.thumbnail || r.url); });
    })()
  ];
  await Promise.all(jobs.map(j => j.catch(() => { })));
  const out = [], src = { wd: 'Wikidata', wp: 'Wikipédia', ol: 'Open Library', cat: 'Commons', cs: 'Commons', ov: 'Openverse' };
  for (const k of ['wd', 'wp', 'ol', 'cat', 'cs', 'ov']) for (const u of groups[k]) if (!out.some(o => o.u === u)) out.push({ u, src: src[k] });
  return out;
}
let pickCtx = null;
function openImgPicker(kind, name) {
  pickCtx = { kind, name };
  const d = $('#dlg-img');
  $('#img-title').textContent = name;
  const f = $('#form-book');
  if (kind === 'capa') pickCtx.book = { isbn: f.elements.isbn.value, titulo: f.elements.titulo.value, autores: f.elements.autores.value, capa: f.elements.capa.value };
  $('#img-q').value = kind === 'capa' ? `${name} ${authorsOf({ autores: f.elements.autores.value })[0] || ''}`.trim()
    : kind === 'editora' ? `${name} logo` : kind === 'autor' ? name : `${name} livros`;
  $('#img-url').value = '';

  $('#img-reset').classList.toggle('hidden', kind === 'capa' || !customImg(kind, name));
  $('#img-grid').className = 'img-grid' + (kind === 'editora' ? ' contain' : kind === 'capa' ? ' covers' : '');
  $('#dlg-img .dlg-top span').textContent = kind === 'capa' ? 'Trocar capa' : 'Trocar imagem';
  d.showModal();
  runImgSearch();
}
async function runImgSearch() {
  const q = $('#img-q').value.trim(); if (!q || !pickCtx) return;
  $('#img-google').href = 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(pickCtx.kind === 'capa' ? q + ' livro capa' : q);
  $('#img-google-isbn').classList.toggle('hidden', !(pickCtx.kind === 'capa' && hasIsbn(pickCtx.book)));
  if (pickCtx.kind === 'capa') $('#img-google-isbn').href = 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(pickCtx.book?.isbn || '');
  const grid = $('#img-grid'), ctx = pickCtx;
  grid.innerHTML = '<p class="muted">Buscando imagens…</p>';
  let res;
  if (ctx.kind === 'capa') {
    const first = ctx.firstQ === undefined ? (ctx.firstQ = q) : ctx.firstQ;
    const book = q === first ? ctx.book : { isbn: '', titulo: q, autores: '', capa: '' };
    const [cv, im] = await Promise.all([findCovers(book).catch(() => []), searchImages(q + ' capa livro', 'capa').catch(() => [])]);
    res = [...cv.map(u => ({ u, src: 'capa' })), ...im.filter(r => !cv.includes(r.u))];
  } else res = ctx.kind === 'autor' ? await searchAuthorImages(q) : await searchImages(q, ctx.kind);
  if (pickCtx !== ctx) return;
  grid.innerHTML = res.length ? '' : '<p class="muted">Nada encontrado. Tente outras palavras ou cole o endereço de uma imagem.</p>';
  for (const r of res) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'img-opt'; b.title = r.src;
    b.innerHTML = `<img src="${esc(r.u)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
    b.querySelector('img').onerror = () => b.remove();
    b.onclick = () => chooseImg(r.u);
    grid.appendChild(b);
  }
}
async function chooseImg(url) {
  if (!pickCtx) return;
  const { kind, name } = pickCtx;
  $('#dlg-img').close();
  if (kind === 'capa') {
    const f = $('#form-book'); f.elements.capa.value = url; $('#cover-preview').src = url;
    toast('Capa trocada. Toque em salvar para gravar.'); return;
  }
  await setCustomImg(kind, name, url);
}

/* ---------- Página de autores (cards com foto, carrossel de capas e biografia) ---------- */
// Biografia e gêneros editados ficam na aba Imagens da planilha (tipo autor-bio / autor-generos),
// então valem em todos os aparelhos sem precisar trocar o script.
const BIO_KEY = 'livros.bios';
let _bios = null;
const bioCache = () => _bios || (_bios = JSON.parse(localStorage.getItem(BIO_KEY) || '{}'));
const saveBios = () => { try { localStorage.setItem(BIO_KEY, JSON.stringify(_bios)); } catch { } };
const autoBio = name => bioCache()[norm(name)]?.b || '';
const authorBio = name => customImg('autor-bio', name) || autoBio(name);
function autoGenres(books) {
  const m = new Map();
  for (const b of books) { const g = String(b.genero || '').trim(); if (g) { const k = norm(g); m.set(k, { g, n: (m.get(k)?.n || 0) + 1 }); } }
  return [...m.values()].sort((a, b) => b.n - a.n || a.g.localeCompare(b.g, 'pt-BR')).map(x => x.g);
}
const splitGenres = s => String(s || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);
const authorGenres = (name, books) => { const c = customImg('autor-generos', name); return c ? splitGenres(c) : autoGenres(books); };
const genreChips = list => list.length ? list.map(g => `<span class="tag">${esc(g)}</span>`).join('') : '<span class="muted small">Sem gênero definido</span>';
const countTxt = n => `${n} ${n === 1 ? 'livro' : 'livros'}`;

// "(Rio de Janeiro, 21 de junho de 1839 — Rio de Janeiro, 29 de setembro de 1908)" -> "(1839–1908)"
function shortBio(text, max = 420) {
  let s = String(text || '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/\s*\(((?:[^()]|\([^()]*\))*)\)/g, (m, inner) => {
    const ys = inner.match(/\b1[0-9]{3}\b|\b20[0-9]{2}\b/g) || [];
    if (/pronúncia|AFI|\//i.test(inner)) return '';
    if (ys.length >= 2) return ` (${ys[0]}–${ys[ys.length - 1]})`;
    if (ys.length === 1 && inner.length > 12) return ` (n. ${ys[0]})`;
    return inner.length > 60 ? '' : m;
  });
  const parts = s.split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ"“])/);
  let out = '';
  for (const p of parts) { if (out && (out + ' ' + p).length > max) break; out = out ? out + ' ' + p : p; }
  return out.length > max + 120 ? out.slice(0, max).replace(/\s+\S*$/, '') + '…' : out;
}
async function wikiBio(name) {
  const u = `https://pt.wikipedia.org/w/api.php?action=query&format=json&origin=*&redirects=1&generator=search` +
    `&gsrsearch=${encodeURIComponent(name)}&gsrlimit=5&prop=description|extracts&exintro=1&explaintext=1&exsentences=5&exlimit=max`;
  const d = await getJson(u);
  const pages = Object.values(d?.query?.pages || {}).sort((a, b) => a.index - b.index);
  const ln = lastName(name);
  for (const p of pages) {
    if (!p.extract || !norm(p.title).includes(ln)) continue;
    if (!WRITER.test(norm(p.description || '')) && !WRITER.test(norm(p.extract.slice(0, 300)))) continue;
    return { b: shortBio(p.extract), src: `https://pt.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}` };
  }
  return null;
}
const bioQueue = []; let bioBusy = false;
function queueBio(name, force) {
  const c = bioCache()[norm(name)];
  if (!force && c && (c.b || Date.now() - c.t < 7 * 864e5)) return;
  if (!bioQueue.includes(name)) bioQueue.push(name);
  return runBios();
}
async function runBios() {
  if (bioBusy) return; bioBusy = true;
  while (bioQueue.length) {
    const name = bioQueue.shift();
    let r = null; try { r = await wikiBio(name); } catch { }
    bioCache()[norm(name)] = { b: r?.b || '', src: r?.src || '', t: Date.now() }; saveBios();
    if (!customImg('autor-bio', name)) document.querySelectorAll('[data-bio]').forEach(el => {
      if (norm(el.dataset.bio) === norm(name)) setBioText(el, r?.b || '');
    });
    document.dispatchEvent(new CustomEvent('bio', { detail: name }));
  }
  bioBusy = false;
}
function setBioText(el, txt) {
  el.textContent = txt || 'Sem biografia ainda. Toque no lápis para escrever uma.';
  el.classList.toggle('muted', !txt);
}
const bioObs = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
  if (e.isIntersecting) { bioObs.unobserve(e.target); queueBio(e.target.dataset.bio); }
}), { rootMargin: '300px 0px' }) : null;
function observeBios() {
  document.querySelectorAll('[data-bio]').forEach(el => {
    if (el.dataset.obs || customImg('autor-bio', el.dataset.bio)) return;
    el.dataset.obs = 1;
    if (bioObs) bioObs.observe(el); else queueBio(el.dataset.bio);
  });
}

function authorCard(g) {
  const bio = authorBio(g.name), tried = bioCache()[norm(g.name)];
  const pending = !bio && !(tried && Date.now() - tried.t < 7 * 864e5);
  const edit = `<button type="button" class="ac-edit" data-edit aria-label="Editar ${esc(g.name)}"><svg><use href="#i-edit"/></svg></button>`;
  return `<article class="author-card" data-author="${esc(g.name)}" tabindex="0" aria-label="${esc(g.name)}. Toque para ver a biografia">
    <div class="ac-inner">
      <div class="ac-face ac-front">${edit}
        <div class="ac-head">
          <div ${circleAttrs('autor', g.name)}>${circleInner('autor', g)}</div>
          <div class="ac-title"><h3>${esc(g.name)}</h3>
            <a class="count-link" href="#autor/${encodeURIComponent(g.name)}">${countTxt(g.books.length)}</a></div>
        </div>
        ${coversRow(g)}
        <span class="ac-hint">Toque para ver a bio ↻</span>
      </div>
      <div class="ac-face ac-back" aria-hidden="true">${edit}
        <h3>${esc(g.name)}</h3>
        <p class="bio-text${bio ? '' : ' muted'}" ${pending ? `data-bio="${esc(g.name)}"` : ''}>${esc(bio || (pending ? 'Buscando biografia…' : 'Sem biografia ainda. Toque no lápis para escrever uma.'))}</p>
        <span class="ac-hint">Toque para voltar ↻</span>
      </div>
    </div>
  </article>`;
}
function renderAuthors() {
  if (route().view !== 'authors') return;
  const q = norm($('#author-q').value), sort = $('#author-sort').value;
  let A = authorGroups();
  if (sort === 'nome') A = [...A].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const shown = q ? A.filter(g => norm(g.name).includes(q)) : A;
  $('#authors-count').textContent = A.length ? (q ? `${shown.length} de ${A.length} autores` : `${A.length} ${A.length === 1 ? 'autor' : 'autores'}`) : '';
  $('#author-cards').innerHTML = shown.length ? shown.map(authorCard).join('')
    : `<p class="empty">${A.length ? 'Nenhum autor com esse nome.' : 'Os autores dos seus livros aparecem aqui.'}</p>`;
  document.querySelectorAll('#author-cards .author-card').forEach(c => {
    fitAuthorCard(c); if (acRO) c.querySelectorAll('.ac-face').forEach(f => acRO.observe(f));
  });
  observePhotos(); observeBios();
}
// Para não perder o que já foi digitado, a busca é feita sem redesenhar a página inteira.
$('#author-q').addEventListener('input', renderAuthors);
$('#author-sort').onchange = () => { localStorage.setItem('livros.autores.ordem', $('#author-sort').value); renderAuthors(); };
$('#author-sort').value = localStorage.getItem('livros.autores.ordem') || 'livros';
// O card tem a altura do lado que está à mostra: a frente pelo conteúdo, o verso pelo tamanho da bio.
function fitAuthorCard(c) {
  if (!c) return;
  const f = c.querySelector(c.classList.contains('flipped') ? '.ac-back' : '.ac-front');
  c.querySelector('.ac-inner').style.height = f.offsetHeight + 'px';
}
const acRO = 'ResizeObserver' in window ? new ResizeObserver(es => es.forEach(e => fitAuthorCard(e.target.closest('.author-card')))) : null;
function flipAuthor(c) {
  const on = c.classList.toggle('flipped');
  fitAuthorCard(c);
  c.querySelector('.ac-front').setAttribute('aria-hidden', on);
  c.querySelector('.ac-back').setAttribute('aria-hidden', !on);
}
$('#author-cards').addEventListener('click', e => {
  if (e.target.closest('a')) return;
  const c = e.target.closest('[data-author]'); if (!c) return;
  if (e.target.closest('[data-edit]')) { go('#autor-editar/' + encodeURIComponent(c.dataset.author)); return; }
  flipAuthor(c);
});
$('#author-cards').addEventListener('keydown', e => {
  const c = e.target.closest('[data-author]');
  if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); flipAuthor(c); }
});

/* ---------- Página de editoras (cards com logo e carrossel de capas) ---------- */
// Carrossel com as capas dos livros do grupo (usado nos cards de autores, editoras e gêneros).
function coversRow(g) {
  const books = collapseWorks([...g.books].sort(byAuthor));
  return `<div class="pc-row">${books.map(b => {
    const first = isVol(b) ? (workVolumes(b).find(x => x.capa) || b) : b;
    return `<div class="pc-cv" title="${esc(isVol(b) ? b.obra : b.titulo)}">${coverHtml(first)}</div>`;
  }).join('')}</div>`;
}
function publisherCard(g) {
  return `<article class="pub-card" data-pub="${esc(g.name)}" tabindex="0" role="link" aria-label="${esc(g.name)}, ${countTxt(g.books.length)}">
    <div class="ac-head">
      <div ${circleAttrs('editora', g.name)}>${circleInner('editora', g)}</div>
      <div class="ac-title"><h3>${esc(g.name)}</h3><span class="count-link">${countTxt(g.books.length)}</span></div>
    </div>
    ${coversRow(g)}
    <span class="ac-hint">Toque para ver os livros</span>
    <button type="button" class="ac-edit" data-edit aria-label="Editar ${esc(g.name)}"><svg><use href="#i-edit"/></svg></button>
  </article>`;
}
function renderPublishers() {
  if (route().view !== 'publishers') return;
  const q = norm($('#pub-q').value), sort = $('#pub-sort').value;
  let P = publisherGroups();
  if (sort === 'nome') P = [...P].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const shown = q ? P.filter(g => norm(g.name).includes(q)) : P;
  $('#pubs-count').textContent = P.length ? (q ? `${shown.length} de ${P.length} editoras` : `${P.length} ${P.length === 1 ? 'editora' : 'editoras'}`) : '';
  $('#pub-cards').innerHTML = shown.length ? shown.map(publisherCard).join('')
    : `<p class="empty">${P.length ? 'Nenhuma editora com esse nome.' : 'As editoras dos seus livros aparecem aqui.'}</p>`;
  observePhotos();
}
$('#pub-q').addEventListener('input', renderPublishers);
$('#pub-sort').onchange = () => { localStorage.setItem('livros.editoras.ordem', $('#pub-sort').value); renderPublishers(); };
$('#pub-sort').value = localStorage.getItem('livros.editoras.ordem') || 'livros';
const openPub = c => go('#editora/' + encodeURIComponent(c.dataset.pub));
$('#pub-cards').addEventListener('click', e => {
  const c = e.target.closest('[data-pub]'); if (!c) return;
  if (e.target.closest('[data-edit]')) { go('#editora-editar/' + encodeURIComponent(c.dataset.pub)); return; }
  openPub(c);
});
$('#pub-cards').addEventListener('keydown', e => { const c = e.target.closest('[data-pub]'); if (c && e.target === c && e.key === 'Enter') openPub(c); });

/* ---------- Página de gêneros (cards com carrossel de capas) ---------- */
function genreCard(g) {
  return `<article class="pub-card genre-card" data-genre="${esc(g.name)}" tabindex="0" role="link" aria-label="${esc(g.name)}, ${countTxt(g.books.length)}">
    <div class="ac-head">
      <div ${circleAttrs('genero', g.name)}>${circleInner('genero', g)}</div>
      <div class="ac-title"><h3>${esc(g.name)}</h3><span class="count-link">${countTxt(g.books.length)}</span></div>
    </div>
    ${coversRow(g)}
    <span class="ac-hint">Toque para ver os livros</span>
  </article>`;
}
function renderGenres() {
  if (route().view !== 'genres') return;
  const q = norm($('#genre-q').value), sort = $('#genre-sort').value;
  let G = genreGroups();
  if (sort === 'nome') G = [...G].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const shown = q ? G.filter(g => norm(g.name).includes(q)) : G;
  $('#genres-count').textContent = G.length ? (q ? `${shown.length} de ${G.length} gêneros` : `${G.length} ${G.length === 1 ? 'gênero' : 'gêneros'}`) : '';
  $('#genre-cards').innerHTML = shown.length ? shown.map(genreCard).join('')
    : `<p class="empty">${G.length ? 'Nenhum gênero com esse nome.' : 'Preencha o gênero dos livros para vê-los aqui.'}</p>`;
}
$('#genre-q').addEventListener('input', renderGenres);
$('#genre-sort').onchange = () => { localStorage.setItem('livros.generos.ordem', $('#genre-sort').value); renderGenres(); };
$('#genre-sort').value = localStorage.getItem('livros.generos.ordem') || 'livros';
const openGenre = c => go('#genero/' + encodeURIComponent(c.dataset.genre));
$('#genre-cards').addEventListener('click', e => { const c = e.target.closest('[data-genre]'); if (c) openGenre(c); });
$('#genre-cards').addEventListener('keydown', e => { const c = e.target.closest('[data-genre]'); if (c && e.target === c && e.key === 'Enter') openGenre(c); });

/* Voltar das páginas de autor leva à lista de autores (a hierarquia está em Navegação). */
const backToAuthors = () => nav('#autores');
const replaceAuthorRoute = hash => navReplace(hash);

/* Editar autor */
let aeName = '';
function aePicHtml() {
  const g = authorGroups().find(x => norm(x.name) === norm(aeName)) || { name: aeName, books: [] };
  const old = $('#ae-pic'), tmp = document.createElement('div');
  tmp.innerHTML = `<button type="button" id="ae-pic" ${circleAttrs('autor', g.name).replace('class="circle', 'class="circle big')} aria-label="Trocar foto">${circleInner('autor', g)}</button>`;
  const pic = tmp.firstElementChild; old.replaceWith(pic);
  pic.onclick = () => openImgPicker('autor', aeName);
  observePhotos();
}
function aeBioSrc() {
  const c = bioCache()[norm(aeName)];
  $('#ae-bio-src').innerHTML = customImg('autor-bio', aeName) ? 'Biografia escrita por você.'
    : c?.src ? `Resumo da <a href="${esc(c.src)}" target="_blank" rel="noopener">Wikipedia</a>. Você pode mudar o texto.` : '';
}
function openAuthorEdit(name) {
  const g = authorGroups().find(x => norm(x.name) === norm(name));
  aeName = g ? g.name : name;
  $('#title').textContent = 'Editar autor';
  const f = $('#form-author'); fillDatalists();
  f.elements.nome.value = aeName;
  f.elements.bio.value = authorBio(aeName);
  f.elements.generos.value = authorGenres(aeName, g?.books || []).join(', ');
  const n = g?.books.length || 0;
  $('#ae-count').textContent = `${countTxt(n)} no seu acervo ›`;
  $('#ae-count').onclick = e => { e.preventDefault(); replaceAuthorRoute('#autor/' + encodeURIComponent(aeName)); };
  aePicHtml(); aeBioSrc();
  if (!f.elements.bio.value) { f.elements.bio.placeholder = 'Buscando na Wikipedia…'; queueBio(aeName); }
}
document.addEventListener('bio', e => {
  if (route().view === 'authorEdit' && norm(e.detail) === norm(aeName)) {
    const t = $('#form-author').elements.bio;
    if (!t.value) t.value = autoBio(aeName);
    t.placeholder = 'Escreva uma pequena biografia'; aeBioSrc();
  }
  if (route().view === 'shelf' && route().kind === 'autor' && norm(route().name) === norm(e.detail)) renderShelf();
});
$('#ae-wiki').onclick = async () => {
  const t = $('#form-author').elements.bio;
  t.value = ''; t.placeholder = 'Buscando na Wikipedia…';
  await queueBio(aeName, true);
  while (bioBusy) await new Promise(r => setTimeout(r, 200));
  t.value = autoBio(aeName); t.placeholder = 'Escreva uma pequena biografia';
  if (!t.value) toast('Não achei biografia na Wikipedia. Você pode escrever uma.', 4000);
  aeBioSrc();
};
$('#ae-cancel').onclick = backToAuthors;

async function saveExtra(kind, name, val) {
  const x = { tipo: kind, nome: name, url: val, pend: true };
  imgStore()[imgKey(kind, name)] = x; saveImgStore();
  const ok = await pushImage(x);
  if (!val) { delete imgStore()[imgKey(kind, name)]; saveImgStore(); }
  return ok;
}
function renameInAuthors(autores, oldName, newName) {
  return splitAuthors(autores).map(a => norm(displayAuthor(a)) === norm(oldName) ? newName : a).join('; ');
}
$('#form-author').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target, btn = $('#ae-save');
  const oldName = aeName, newName = f.elements.nome.value.trim().replace(/\s+/g, ' ');
  if (!newName) return;
  const g = authorGroups().find(x => norm(x.name) === norm(oldName)) || { name: oldName, books: [] };
  const bio = f.elements.bio.value.trim(), gen = splitGenres(f.elements.generos.value).join(', ');
  const bioVal = bio === autoBio(oldName) ? '' : bio;
  const genVal = gen === autoGenres(g.books).join(', ') ? '' : gen;
  btn.disabled = true;
  let fail = 0;
  try {
    if (newName !== oldName) {
      // Troca o nome em todos os livros desse autor.
      let i = 0;
      for (const b of g.books) {
        toast(`Atualizando livros ${++i} de ${g.books.length}…`, 60000);
        try {
          const saved = await api('saveBook', { book: { ...b, autores: renameInAuthors(b.autores, oldName, newName) } });
          const k = state.livros.findIndex(x => x.isbn === saved.isbn);
          if (k >= 0) state.livros[k] = { ...state.livros[k], ...saved };
        } catch { fail++; }
      }
      persist();
      // Leva junto a foto e a biografia já encontradas.
      const ph = photoCache()[norm(oldName)]; if (ph) { photoCache()[norm(newName)] = ph; savePhotos(); }
      const bc = bioCache()[norm(oldName)]; if (bc) { bioCache()[norm(newName)] = bc; saveBios(); }
      const pic = customImg('autor', oldName);
      if (pic) { if (!(await saveExtra('autor', newName, pic))) fail++; await saveExtra('autor', oldName, ''); }
      for (const k of ['autor-bio', 'autor-generos']) if (customImg(k, oldName)) await saveExtra(k, oldName, '');
    }
    const okB = (bioVal || customImg('autor-bio', newName)) ? await saveExtra('autor-bio', newName, bioVal) : true;
    const okG = (genVal || customImg('autor-generos', newName)) ? await saveExtra('autor-generos', newName, genVal) : true;
    if (newName !== oldName) renameAnchor('#autores', 'data-author', newName);
    render();
    toast(fail ? `⚠️ ${fail} ${fail === 1 ? 'livro não foi atualizado' : 'livros não foram atualizados'}. Tente de novo.`
      : okB && okG ? 'Autor salvo ✔️'
      : imgServer === false ? '⚠️ Salvo só neste aparelho. Atualize o script da planilha para valer em todos.'
      : '⚠️ Salvo neste aparelho; o envio à planilha falhou.', fail || !(okB && okG) ? 6000 : 2500);
    backToAuthors();
  } finally { btn.disabled = false; }
});
$('#shelf-edit').onclick = () => replaceAuthorRoute('#autor-editar/' + encodeURIComponent(route().name));

/* Editar editora */
const backToPubs = () => nav('#editoras');
let peName = '';
const pubGroup = name => publisherGroups().find(x => norm(x.name) === norm(name)) || { name, books: [] };
function pePicHtml() {
  const g = pubGroup(peName);
  const old = $('#pe-pic'), tmp = document.createElement('div');
  tmp.innerHTML = `<button type="button" id="pe-pic" ${circleAttrs('editora', g.name).replace('class="circle', 'class="circle big')} aria-label="Trocar logo">${circleInner('editora', g)}</button>`;
  const pic = tmp.firstElementChild; old.replaceWith(pic);
  pic.onclick = () => openImgPicker('editora', peName);
  observePhotos();
}
function peMergeHint() {
  const v = $('#form-pub').elements.nome.value.trim().replace(/\s+/g, ' ');
  const other = v && norm(v) !== norm(peName) && publisherGroups().find(x => norm(x.name) === norm(v));
  $('#pe-merge').textContent = other ? `Já existe a editora "${other.name}" (${countTxt(other.books.length)}). Ao salvar, as duas viram uma só.` : '';
  $('#pe-merge').classList.toggle('hidden', !other);
}
function openPubEdit(name) {
  peName = pubGroup(name).name;
  $('#title').textContent = 'Editar editora';
  const f = $('#form-pub');
  f.elements.nome.value = peName;
  const n = pubGroup(peName).books.length;
  $('#pe-count').textContent = `${countTxt(n)} no seu acervo ›`;
  $('#pe-count').onclick = e => { e.preventDefault(); navReplace('#editora/' + encodeURIComponent(peName)); };
  pePicHtml(); peMergeHint();
}
$('#form-pub').elements.nome.addEventListener('input', peMergeHint);
$('#pe-cancel').onclick = backToPubs;
$('#form-pub').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target, btn = $('#pe-save');
  const oldName = peName, newName = f.elements.nome.value.trim().replace(/\s+/g, ' ');
  if (!newName) return;
  if (newName === oldName) { backToPubs(); return; }
  // Troca o nome em todos os cadastros com essa editora (inclusive o do box, que não aparece na lista).
  const books = state.livros.filter(b => norm(String(b.editora || '').trim()) === norm(oldName));
  btn.disabled = true;
  let fail = 0, i = 0;
  try {
    for (const b of books) {
      toast(`Atualizando livros ${++i} de ${books.length}…`, 60000);
      try {
        const saved = await api('saveBook', { book: { ...b, editora: newName } });
        const k = state.livros.findIndex(x => x.isbn === saved.isbn);
        if (k >= 0) state.livros[k] = { ...state.livros[k], ...saved };
      } catch { fail++; }
    }
    persist();
    // Leva junto o logo (o escolhido à mão ou o encontrado automaticamente).
    if (norm(oldName) !== norm(newName)) {
      const lg = logoCache()[norm(oldName)];
      if (lg?.u && !logoCache()[norm(newName)]?.u) { logoCache()[norm(newName)] = lg; saveLogos(); }
      const pic = customImg('editora', oldName);
      if (pic) {
        if (!customImg('editora', newName) && !(await saveExtra('editora', newName, pic))) fail++;
        await saveExtra('editora', oldName, '');
      }
    }
    renameAnchor('#editoras', 'data-pub', pubGroup(newName).name, true);
    render();
    toast(fail ? `⚠️ ${fail} ${fail === 1 ? 'livro não foi atualizado' : 'livros não foram atualizados'}. Tente de novo.` : 'Editora salva ✔️', fail ? 6000 : 2500);
    backToPubs();
  } finally { btn.disabled = false; }
});
$('#shelf-pub-edit').onclick = () => navReplace('#editora-editar/' + encodeURIComponent(route().name));

/* ---------- Detalhe do livro ---------- */
function openBook(isbn) {
  const b = findBook(isbn); if (!b) return;
  if (isBox(b)) { openBox(b); return; }
  bookEntry(isbn);
  const same = state.current === b && $('#dlg-book').open;
  state.current = b;
  volCtx = isVol(b) ? { obra: b.obra, key: workKey(b), total: workTotal(b), n: volNum(b) || 1 } : null;
  const bxo = boxOf(b), items = bxo ? boxItems(bxo) : [];
  boxCtx = bxo ? { box: bxo, items, i: items.indexOf(b) } : null;
  $('#btn-edit').classList.remove('hidden'); $('#btn-delete').classList.remove('hidden');
  const l = openLoan(isbn);
  const hist = state.emprestimos.filter(x => x.isbn === isbn);
  const others = parseReaders(b.leituras).filter(r => norm(r.nome) !== norm(myName()));
  const authorLinks = authorsOf(b).map(a => `<a href="#autor/${encodeURIComponent(a)}" data-close>${esc(a)}</a>`).join(', ');
  const st = readingByMe(b) ? 'lendo' : wantByMe(b) ? 'quero' : readByMe(b) ? 'lido' : '';
  const d = myReadDate(b) ? fmtDate(myReadDate(b)) : '';
  const stLine = st === 'lido' ? `Você leu${d ? ' em ' + d : ''}` : st === 'lendo' ? `Lendo${d ? ' desde ' + d : ''}` : st === 'quero' ? `Na sua lista de leitura${d ? ' desde ' + d : ''}` : '';
  const MARK_IC = { lido: 'i-read', lendo: 'i-reading', quero: 'i-want' };
  const btn = (v, t) => `<button type="button" data-mark="${v}" class="${st === v ? 'on' : ''}" aria-pressed="${st === v}"><svg><use href="#${MARK_IC[v]}"/></svg>${t}</button>`;
  const details = [
    b.subtitulo && `<p><b>${esc(b.subtitulo)}</b></p>`,
    b.sinopse ? `<p class="sinopse">${esc(b.sinopse)}</p>` : '<p class="muted"><i>Este livro ainda não tem sinopse.</i></p>',
    `<p class="muted small">${[b.paginas && b.paginas + ' páginas', b.genero && 'Gênero: ' + b.genero, cddOf(b) && 'CDD: ' + cddOf(b), b.localizacao && 'Onde está: ' + b.localizacao, b.dono && (isPego(b) ? 'De: ' : 'Dono: ') + b.dono, +b.exemplares > 1 && b.exemplares + ' exemplares'].filter(Boolean).map(esc).join('<br>')}</p>`,
    others.length && `<p class="muted small">Também leram: ${others.map(r => esc(r.nome) + (r.lendo ? ' (lendo)' : r.quero ? ' (quer ler)' : r.data ? ' (' + fmtDate(r.data) + ')' : '')).join(', ')}</p>`,
    hist.length && `<p class="muted small">Empréstimos: ${hist.map(h => esc(h.pessoa) + ' (' + fmtDate(h.data_emprestimo) + ')').join(', ')}</p>`
  ].filter(Boolean).join('');
  $('#dlg-isbn').textContent = (hasIsbn(b) ? 'ISBN ' + b.isbn : 'Sem ISBN') + (cddOf(b) ? ' · CDD ' + cddOf(b) : '');
  $('#dlg-book-body').innerHTML = volNavHtml() + boxBarHtml() + `
    <button type="button" class="flip" aria-label="Virar a capa e ver a sinopse">
      <div class="flip-in">
        <div class="face front">${coverHtml(b)}<span class="flip-hint">Sinopse</span></div>
        <div class="face back"><h4>Sinopse</h4>${details}<span class="flip-hint">Voltar à capa</span></div>
      </div>
    </button>
    <h3>${esc(b.titulo)}</h3>
    <div class="by">${authorLinks}</div>
    ${b.editora ? `<div class="muted">${esc(b.editora)}</div>` : ''}
    ${b.ano ? `<div class="muted">${esc(b.ano)}</div>` : ''}
    ${stLine || l ? `<div class="chips">${stLine ? `<span class="badge ${st === 'lido' ? 'read' : ''}">${stLine}</span>` : ''}${l ? `<span class="badge ${isLate(l) ? 'late' : ''}">Emprestado a ${esc(l.pessoa)}</span>` : ''}</div>` : ''}
    <div class="acts">${btn('lido', 'Já li')}${btn('quero', 'Quero ler')}${btn('lendo', 'Lendo')}<button type="button" data-lend class="${l ? 'on' : ''}"><svg><use href="#i-lent"/></svg>${l ? 'Emprestado' : 'Emprestar'}</button></div>`;
  $('#loan-info').innerHTML = l ? `<div class="card"><p><b>Emprestado a ${esc(l.pessoa)}</b>${l.por && !myLoan(l) ? ' por ' + esc(l.por) : ''}${l.contato ? ' · ' + esc(l.contato) : ''}</p>
    <p class="muted">Desde ${fmtDate(l.data_emprestimo)}${l.devolver_ate ? ' · devolver até ' + fmtDate(l.devolver_ate) : ''}${isLate(l) ? ' · <b class="danger">atrasado</b>' : ''}</p>
    <button type="button" class="primary" data-return="${esc(l.id)}">Marcar devolução</button></div>` : '';
  if (isPego(b)) {
    // Livro de outra pessoa: sem botões de leitura nem de emprestar.
    $('#dlg-book-body .acts').remove();
    const dv = pegoDevolvido(b);
    $('#loan-info').innerHTML = `<div class="card"><p><b>Pego emprestado de ${esc(b.dono || '?')}</b> · com ${esc(pegoQuem(b))}</p>
      <p class="muted">${b.cadastrado_em ? 'Desde ' + fmtDate(b.cadastrado_em) : ''}${dv ? ' · devolvido em ' + fmtDate(dv) : ''}</p>
      ${dv ? '' : `<button type="button" class="primary" data-devolver="${esc(b.isbn)}">Devolvi ao dono</button>`}</div>`;
  }
  const fl = $('#form-lend'); fl.reset(); fl.elements.data_emprestimo.value = today();
  fl.classList.toggle('hidden', !!l || isPego(b));
  if (isPego(b)) $('#lend-panel').classList.remove('hidden');
  else if (!same) $('#lend-panel').classList.add('hidden');
  if (!$('#dlg-book').open) { $('#dlg-book').showModal(); $('#dlg-book').scrollTop = 0; }
  centerVolDot();
}

// Janela do box: capa, dados e as capas dos livros que já estão cadastrados nele.
function openBox(b) {
  bookEntry(b.isbn);
  state.current = b; volCtx = null; boxCtx = null;
  $('#btn-edit').classList.remove('hidden'); $('#btn-delete').classList.remove('hidden');
  $('#lend-panel').classList.add('hidden'); $('#loan-info').innerHTML = '';
  const items = boxItems(b), total = boxTotal(b), falta = Math.max(0, total - items.length);
  const authorLinks = authorsOf(b).map(a => `<a href="#autor/${encodeURIComponent(a)}" data-close>${esc(a)}</a>`).join(', ');
  const details = [
    b.subtitulo && `<p><b>${esc(b.subtitulo)}</b></p>`,
    b.sinopse ? `<p class="sinopse">${esc(b.sinopse)}</p>` : '<p class="muted"><i>Este box ainda não tem sinopse.</i></p>',
    `<p class="muted small">${[b.localizacao && 'Onde está: ' + b.localizacao, b.dono && 'Dono: ' + b.dono].filter(Boolean).map(esc).join('<br>')}</p>`
  ].filter(Boolean).join('');
  $('#dlg-isbn').textContent = (hasIsbn(b) ? 'ISBN ' + b.isbn : 'Sem ISBN') + ' · Box';
  const tiles = items.map(x => `<button type="button" class="bx-it" data-openisbn="${esc(x.isbn)}" title="${esc(x.titulo)}">${coverHtml(x)}</button>`).join('') +
    Array.from({ length: falta }, () => '<span class="bx-it miss" aria-hidden="true"></span>').join('');
  $('#dlg-book-body').innerHTML = `
    <button type="button" class="flip" aria-label="Virar a capa e ver a sinopse">
      <div class="flip-in">
        <div class="face front">${coverHtml(b)}<span class="flip-hint">Sinopse</span></div>
        <div class="face back"><h4>Sinopse</h4>${details}<span class="flip-hint">Voltar à capa</span></div>
      </div>
    </button>
    <h3>${esc(b.titulo)}</h3>
    ${authorLinks ? `<div class="by">${authorLinks}</div>` : ''}
    ${b.editora ? `<div class="muted">${esc(b.editora)}</div>` : ''}
    ${b.ano ? `<div class="muted">${esc(b.ano)}</div>` : ''}
    <p class="box-count"><svg><use href="#i-box"/></svg><span>Box com ${total || '?'} livros · ${items.length} ${items.length === 1 ? 'cadastrado' : 'cadastrados'}${falta ? `, ${falta === 1 ? 'falta 1' : 'faltam ' + falta}` : ''}</span></p>
    ${tiles ? `<div class="bx-grid">${tiles}</div>` : ''}
    <div class="acts2"><button type="button" class="primary" data-addbox><svg><use href="#i-plus"/></svg>Adicionar livro ao box</button></div>`;
  if (!$('#dlg-book').open) { $('#dlg-book').showModal(); }
  $('#dlg-book').scrollTop = 0;
}
// Barra do livro que está dentro de um box: nome do box (abre o box) e setas para os outros livros dele.
function boxBarHtml() {
  if (!boxCtx) return '';
  const { box, items, i } = boxCtx;
  const link = `<button type="button" class="box-link" data-openisbn="${esc(box.isbn)}"><svg><use href="#i-box"/></svg><span>${esc(box.titulo)}</span></button>`;
  if (volCtx) return `<div class="box-chip">${link}</div>`;
  return `<div class="volnav"><button type="button" class="ic" data-boxstep="-1" aria-label="Livro anterior do box" ${i <= 0 ? 'disabled' : ''}><svg><use href="#i-back"/></svg></button>
    <div class="grow">${link}<small class="muted">Livro ${i + 1} de ${boxTotal(box)}</small></div>
    <button type="button" class="ic fwd" data-boxstep="1" aria-label="Próximo livro do box" ${i >= items.length - 1 ? 'disabled' : ''}><svg><use href="#i-back"/></svg></button></div>`;
}
function stepBox(d) {
  if (!boxCtx) return;
  const nx = boxCtx.items[boxCtx.i + d]; if (!nx) return;
  const body = $('#dlg-book-body');
  body.classList.remove('slide-l', 'slide-r'); void body.offsetWidth; body.classList.add(d > 0 ? 'slide-l' : 'slide-r');
  openBook(nx.isbn); $('#dlg-book').scrollTop = 0;
}
function addToBox(bx) {
  $('#dlg-book').close();
  pendingBox = bx.isbn;
  go('#adicionar'); resetAdd();
}
// Aviso no topo da tela Adicionar enquanto os livros de um box estão sendo cadastrados.
function showBoxBanner() {
  const el = $('#box-banner'), bx = pendingBox && boxById(pendingBox);
  el.classList.toggle('hidden', !bx || isEdit());
  if (!bx) { el.innerHTML = ''; return; }
  const n = boxItems(bx).length, total = boxTotal(bx), done = total && n >= total;
  el.innerHTML = `<svg><use href="#i-box"/></svg><div class="grow"><b>${done ? 'Box completo!' : 'Cadastrando livros do box'} · ${n} de ${total || '?'}</b><span>${esc(bx.titulo)}</span></div>
    <button type="button" class="small" data-boxstop>${done ? 'Concluir' : 'Parar'}</button>`;
}
// Campos do box no formulário.
function setBoxFields(val) {
  const f = $('#form-book'), self = !!val && val === f.elements.isbn.value;
  $('#f-isbox').checked = !!val;
  $('#f-boxrole').value = self ? 'box' : 'dentro';
  fillBoxSelect(self ? '' : val);
  $('#f-boxqtd').value = self ? f.elements.volumes.value : '';
  syncBoxFields();
}
function fillBoxSelect(cur) {
  const me = $('#form-book').elements.isbn.value;
  const bs = allBoxes().filter(x => x.isbn !== me);
  const lost = cur && !bs.some(x => x.isbn === cur) ? `<option value="${esc(cur)}" selected>Box de ISBN ${esc(cur)} (não encontrado)</option>` : '';
  $('#f-boxsel').innerHTML = lost + bs.map(x => `<option value="${esc(x.isbn)}"${x.isbn === cur ? ' selected' : ''}>${esc(x.titulo)} (${boxItems(x).length} de ${boxTotal(x) || '?'})</option>`).join('') +
    (!lost && !bs.length ? '<option value="">Nenhum box cadastrado ainda</option>' : '');
}
function syncBoxFields() {
  const on = $('#f-isbox').checked, self = $('#f-boxrole').value === 'box';
  $('#box-fields').classList.toggle('hidden', !on);
  $('#box-pick').classList.toggle('hidden', self);
  $('#box-qtd').classList.toggle('hidden', !self);
  $('#box-hint').textContent = !on ? '' : self
    ? 'Use o nome e a foto do box. Depois de salvar, o app já fica pronto para você escanear os livros dele, um por um.'
    : !allBoxes().length ? 'Cadastre primeiro o box: escaneie o ISBN da caixa e escolha "O próprio box".'
    : 'Se o livro também for um volume de uma coleção, marque também "Faz parte de uma obra em volumes".';
}

let volCtx = null;
// Centraliza a bolinha do volume atual dentro do carrossel de bolinhas.
function centerVolDot() {
  const box = document.querySelector('#dlg-book-body .volnav .dots'), on = box?.querySelector('i.on');
  if (!box || !on) return;
  const prev = box.style.scrollBehavior; box.style.scrollBehavior = 'auto';
  box.scrollLeft = on.offsetLeft - box.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
  box.style.scrollBehavior = prev;
}
function volNavHtml() {
  if (!volCtx) return '';
  const { total, n } = volCtx, have = new Set(state.livros.filter(x => isVol(x) && workKey(x) === volCtx.key).map(volNum));
  const dots = Array.from({ length: total }, (_, i) => `<i class="${i + 1 === n ? 'on' : ''}${have.has(i + 1) ? '' : ' miss'}"></i>`).join('');
  return `<div class="volnav"><button type="button" class="ic" data-vol="-1" aria-label="Volume anterior" ${n <= 1 ? 'disabled' : ''}><svg><use href="#i-back"/></svg></button>
    <div class="grow"><b>Volume ${n} de ${total}</b><span class="dots">${dots}</span></div>
    <button type="button" class="ic fwd" data-vol="1" aria-label="Próximo volume" ${n >= total ? 'disabled' : ''}><svg><use href="#i-back"/></svg></button></div>`;
}
function stepVolume(d) {
  if (!volCtx) return;
  const n = volCtx.n + d; if (n < 1 || n > volCtx.total) return;
  const body = $('#dlg-book-body');
  body.classList.remove('slide-l', 'slide-r'); void body.offsetWidth; body.classList.add(d > 0 ? 'slide-l' : 'slide-r');
  const v = state.livros.find(x => isVol(x) && workKey(x) === volCtx.key && volNum(x) === n);
  if (v) openBook(v.isbn); else showMissingVolume(n);
  $('#dlg-book').scrollTop = 0;
}
function showMissingVolume(n) {
  volCtx.n = n;
  const sib = state.livros.find(x => isVol(x) && workKey(x) === volCtx.key);
  $('#btn-edit').classList.add('hidden'); $('#btn-delete').classList.add('hidden');
  $('#dlg-isbn').textContent = 'Volume não cadastrado';
  $('#lend-panel').classList.add('hidden');
  $('#dlg-book-body').innerHTML = volNavHtml() + `
    <div class="missing"><div class="ph-cover" style="background:${tone(volCtx.obra)}">Volume ${n}</div></div>
    <h3>${esc(volCtx.obra)}</h3>
    <p class="muted">O volume ${n} de ${volCtx.total} ainda não está no acervo.</p>
    <div class="acts2">
      <button type="button" class="primary" data-addvol="search">Buscar por título ou ISBN</button>
      <button type="button" data-addvol="noisbn">Cadastrar sem ISBN</button>
    </div>`;
  state.current = sib;
  centerVolDot();
}
function addVolume(how) {
  const { obra, n, total, key } = volCtx;
  const sibs = state.livros.filter(x => isVol(x) && workKey(x) === key);
  const sib = sibs[0] || {};
  pendingVol = { obra, volume: String(n), volumes: String(total) };
  $('#dlg-book').close();
  if (how === 'search') {
    editing = true; go('#adicionar'); resetAdd();
    $('#title-input').value = `${obra} volume ${n}`; runTitleSearch();
    $('#lookup-status').textContent = `Escolha a edição do volume ${n} de ${obra}, ou digite o ISBN.`;
    return;
  }
  const base = String(sib.isbn || 'obra').replace(/-v\d+$/, '');
  const book = { isbn: `${base}-v${n}`, titulo: `${obra} – Volume ${n}`, autores: sib.autores || '', editora: sib.editora || '',
    ano: sib.ano || '', genero: sib.genero || '', dono: sib.dono || '', localizacao: sib.localizacao || '', ...pendingVol };
  state.current = book; fillForm(book); go('#editar');
}

// estado: 'lendo' | 'quero' | 'lido' | 'nada'
async function markMine(b, estado) {
  const readers = parseReaders(b.leituras).filter(r => norm(r.nome) !== norm(myName()));
  if (estado !== 'nada') readers.push({ nome: myName(), data: today(), lendo: estado === 'lendo', quero: estado === 'quero' });
  try {
    const saved = await api('saveBook', { book: { ...b, leituras: formatReaders(readers) } });
    Object.assign(b, saved); persist(); render(); openBook(b.isbn);
    toast(estado === 'lendo' ? 'Boa leitura!' : estado === 'quero' ? 'Anotado na sua lista' : estado === 'lido' ? 'Marcado como lido' : 'Status removido');
  } catch (e) { toast('⚠️ ' + e.message); }
}

/* ---------- Empréstimos ---------- */
let lending = false;
async function lend(ev) {
  ev.preventDefault();
  const f = ev.target; const b = state.current;
  if (lending) return;  // evita registrar duas vezes com toque duplo
  const aberto = openLoan(b.isbn);
  if (aberto) { toast(`Este livro já está emprestado a ${aberto.pessoa}`); return; }
  lending = true; const sb = f.querySelector('[type=submit]'); if (sb) sb.disabled = true;
  const loan = { isbn: b.isbn, titulo: b.titulo, por: myName() };
  for (const el of f.elements) if (el.name) loan[el.name] = el.value.trim();
  try {
    state.emprestimos.push(await api('lend', { loan }));
    persist(); render(); closeBook(); toast('Empréstimo registrado ✔️');
  } catch (e) { toast('⚠️ ' + e.message); }
  finally { lending = false; if (sb) sb.disabled = false; }
}
async function returnLoan(id) {
  try {
    const r = await api('returnLoan', { id, date: today() });
    const l = state.emprestimos.find(x => x.id === id); if (l) l.data_devolucao = r.data_devolucao;
    persist(); render(); toast('Devolução registrada ✔️');
  } catch (e) { toast('⚠️ ' + e.message); }
}

async function devolverPego(isbn) {
  const b = state.pegos.find(x => x.isbn === isbn); if (!b || pegoDevolvido(b)) return;
  if (!confirm(`Marcar "${b.titulo}" como devolvido a ${b.dono || 'o dono'}?`)) return;
  try {
    const saved = await api('saveBook', { book: { ...b, pego_por: `${pegoQuem(b)}; devolvido ${today()}` } });
    putBook(saved); persist(); render();
    if ($('#dlg-book').open) openBook(isbn);
    toast('Devolução registrada ✔️');
  } catch (e) { toast('⚠️ ' + e.message); }
}

/* ---------- Configuração ---------- */
function openConfig() {
  const f = $('#form-config'); const c = cfg();
  f.elements.url.value = c.url || ''; f.elements.token.value = isSession() ? '' : c.token || ''; f.elements.nome.value = c.nome || 'Alfredo';
  const sess = isSession(), pessoal = !sess && ready() && serverUser !== '';
  $('#acct-on').classList.toggle('hidden', !ready());
  $('#form-login').classList.toggle('hidden', ready());
  $('#login-url').classList.toggle('hidden', !!c.url);
  $('#acct-nome').textContent = c.nome || ''; $('#acct-email').textContent = sess ? c.email || '' : 'pela chave do Apps Script';
  // Criar ou trocar a senha: só para quem já entrou (com a senha ou com a chave pessoal)
  $('#acct-senha').classList.toggle('hidden', !sess && !pessoal);
  $('#acct-senha-tit').textContent = c.email ? 'Trocar minha senha' : 'Criar senha para entrar com email';
  $('#acct-senha-info').textContent = c.email ? `Hoje você entra com ${c.email}. Ao trocar, os outros aparelhos precisam entrar de novo.`
    : `Crie a senha de ${c.nome || 'você'}. Depois, em qualquer aparelho, dá para entrar só com este email e esta senha.`;
  const fs = $('#form-senha'); fs.reset(); fs.elements.email.value = c.email || '';
  $('#acct-senha').open = false;
  $('#acct-chave').open = false;
  $('#dlg-config').returnValue = ''; // senão um "Salvar" antigo regravaria a chave ao fechar
  $('#dlg-config').showModal();
}
$('#form-login').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, btn = f.querySelector('[type=submit]');
  const url = (f.elements.url.value.trim() || cfg().url || '').trim();
  if (!url) { toast('Cole o endereço do Apps Script (termina em /exec)'); f.elements.url.focus(); return; }
  btn.disabled = true; btn.textContent = 'Entrando…';
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'login', email: f.elements.email.value.trim(), senha: f.elements.senha.value }) });
    const json = await res.json().catch(() => ({ ok: false, error: 'O script da planilha não respondeu. Ele já foi atualizado?' }));
    if (!json.ok) throw new Error(/Ação desconhecida|Chave inválida/.test(json.error) ? 'Atualize o script da planilha para usar email e senha.' : json.error);
    setCfg({ url, token: json.data.token, nome: json.data.usuario, email: json.data.email });
    f.reset(); $('#dlg-config').close();
    toast(`Olá, ${json.data.usuario}! ✔️`);
    showWho(); loadAll();
  } catch (err) { toast('⚠️ ' + err.message, 5000); }
  finally { btn.disabled = false; btn.textContent = 'Entrar'; }
};
$('#form-senha').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, btn = f.querySelector('[type=submit]');
  if (f.elements.senha.value !== f.elements.senha2.value) { toast('As duas senhas estão diferentes'); return; }
  btn.disabled = true;
  try {
    const r = await api('setPassword', { email: f.elements.email.value.trim(), senha: f.elements.senha.value });
    setCfg({ email: r.email });
    f.reset(); $('#dlg-config').close();
    toast(`Senha salva ✔️ Agora dá para entrar com ${r.email}`, 5000);
  } catch (err) { toast('⚠️ ' + (/Ação desconhecida/.test(err.message) ? 'Atualize o script da planilha para usar email e senha.' : err.message), 5000); }
  finally { btn.disabled = false; }
};
$('#btn-logout').onclick = async () => {
  try { await api('logout'); } catch { /* sai mesmo assim */ }
  setCfg({ token: '', email: '' }); serverUser = null;
  $('#dlg-config').close(); showWho(); openConfig();
};


/* ---------- Navegação ---------- */
const TITLES = { home: 'Meus Livros', list: 'Catálogo', loans: 'Empréstimos', add: 'Adicionar', authors: 'Autores', authorEdit: 'Editar autor', publishers: 'Editoras', pubEdit: 'Editar editora', genres: 'Gêneros' };
const isEdit = () => location.hash === '#editar';
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = h.match(/^(autor|genero|editora)\/(.+)$/);
  if (m) return { view: 'shelf', kind: m[1], name: m[2] };
  const ae = h.match(/^autor-editar\/(.+)$/);
  if (ae) return { view: 'authorEdit', name: ae[1] };
  const pe = h.match(/^editora-editar\/(.+)$/);
  if (pe) return { view: 'pubEdit', name: pe[1] };
  if (h === 'autores') return { view: 'authors' };
  if (h === 'editoras') return { view: 'publishers' };
  if (h === 'generos') return { view: 'genres' };
  if (h === 'editar') return { view: 'add', edit: true };
  if (h === 'emprestimos') return { view: 'home', shelf: 'emprestimos' };
  return { view: { catalogo: 'list', adicionar: 'add' }[h] || 'home' };
}
let editing = false;
function show() {
  const r = route();
  if (r.edit && !state.current) { navReplace('#catalogo'); return; }
  const wasEdit = $('#view-add').classList.contains('edit');
  if (wasEdit && !r.edit) resetAdd();
  $('#view-add').classList.toggle('edit', !!r.edit);
  $('#btn-save').textContent = r.edit ? 'Salvar alterações' : 'Salvar na planilha';
  if (r.edit) { stopScan(); if ($('#form-book').classList.contains('hidden')) fillForm(state.current); }
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + ({ authors: 'authors', authorEdit: 'author-edit', publishers: 'publishers', pubEdit: 'pub-edit' }[r.view] || r.view)));
  document.querySelectorAll('nav.bottom [data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === r.view));
  $('#title').textContent = r.edit ? 'Editar' : TITLES[r.view] || '';
  $('#btn-back').classList.toggle('hidden', r.view === 'home');
  for (const d of ['#dlg-menu', '#dlg-book']) if ($(d).open) $(d).close();
  if (r.view !== 'add') { stopScan(); editing = false; pendingVol = null; pendingBox = null; pendingPego = false; }
  showBoxBanner();
  if (r.view === 'shelf') renderShelf();
  if (r.view === 'authors') renderAuthors();
  if (r.view === 'publishers') renderPublishers();
  if (r.view === 'genres') renderGenres();
  if (r.view === 'authorEdit') openAuthorEdit(r.name);
  if (r.view === 'pubEdit') openPubEdit(r.name);
  if (r.shelf) setShelf(r.shelf);
  if (r.view === 'home') syncPager(false);
  if (r.view === 'add' && !r.edit && !editing && $('#form-book').classList.contains('hidden') && ready()) startScan();
  editing = false;
  restoreScroll(location.hash);
}
{ let sx = 0, sy = 0;
  const body = $('#dlg-book-body');
  body.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  body.addEventListener('touchend', e => {
    if (!volCtx && !boxCtx) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) (volCtx ? stepVolume : stepBox)(dx < 0 ? 1 : -1);
  }, { passive: true });
}
/* Histórico em hierarquia: a pilha do navegador guarda só o caminho até a página atual
   (ex.: Início > Autores > Autor > livro aberto). Voltar/avançar — inclusive o botão voltar
   do celular — anda por esse caminho, e não por todas as páginas abertas antes. */
const DYN = 'dyn';
const normHash = h => (!h || h === '#') ? '#inicio' : h;
const kindOf = h => h.replace(/\/.*$/, '');
function parentOf(h) {
  if (h === '#inicio') return null;
  const k = kindOf(h);
  if (k === '#autor' || k === '#autor-editar') return '#autores';
  if (k === '#editora' || k === '#editora-editar') return '#editoras';
  if (k === '#genero') return '#generos';
  if (h === '#editar') return DYN;   // filha da página de onde foi aberta
  return '#inicio';
}
const sameEntry = (a, b) => a.h === b.h && (a.b || '') === (b.b || '');
const curChain = () => history.state?.nav ? history.state.chain : [{ h: normHash(location.hash) }];
function chainFor(h, cur) {
  const i = cur.findIndex(e => e.h === h && !e.b);
  if (i >= 0) return cur.slice(0, i + 1);           // já está no caminho: sobe até ela
  const p = parentOf(h);
  if (p === null) return [{ h }];
  if (p === DYN) {
    let c = cur.length ? cur : [{ h: '#inicio' }];
    while (c.length > 1 && !c[c.length - 1].b && kindOf(c[c.length - 1].h) === kindOf(h)) c = c.slice(0, -1);
    return [...c, { h }];
  }
  return [...chainFor(p, cur), { h }];
}
const entry = chain => ({ nav: 1, chain });
function pushChain(tgt, k) {
  for (let i = k; i < tgt.length; i++) { anchors.delete(tgt[i].h); history.pushState(entry(tgt.slice(0, i + 1)), '', tgt[i].h); }
}
let pendingNav = null, pendingT;
function nav(h) {
  h = normHash(h);
  const cur = curChain(), tgt = chainFor(h, cur);
  saveScroll(cur);
  let k = 0; while (k < cur.length && k < tgt.length && sameEntry(cur[k], tgt[k])) k++;
  const back = cur.length - k;
  if (!back) {
    if (k === tgt.length) anchors.delete(h);        // tocou na página em que já está: volta ao topo
    pushChain(tgt, k); renderTop(); return;
  }
  pendingNav = { tgt, k };
  history.go(-back);
  clearTimeout(pendingT);
  pendingT = setTimeout(() => {                    // se o navegador não voltou, troca a página atual
    if (!pendingNav) return;
    const p = pendingNav; pendingNav = null;
    history.replaceState(entry(p.tgt), '', p.tgt[p.tgt.length - 1].h); renderTop();
  }, 800);
}
const go = nav;
function navReplace(h) {
  h = normHash(h);
  const tgt = chainFor(h, curChain().slice(0, -1));
  anchors.delete(h);
  history.replaceState(entry(tgt), '', h); renderTop();
}
function goUp() { if (curChain().length > 1) history.back(); else nav('#inicio'); }
function initHistory() {
  const ch = chainFor(normHash(location.hash), [{ h: '#inicio' }]);
  history.replaceState(entry(ch.slice(0, 1)), '', ch[0].h);
  pushChain(ch, 1);
}
let restoringBook = false;
function renderTop() {
  const ch = curChain(), top = ch[ch.length - 1];
  show();
  if (top.b && findBook(top.b)) {
    restoringBook = true;
    try { openBook(top.b); } finally { restoringBook = false; }
  }
}
window.addEventListener('popstate', () => {
  if (pendingNav) { const p = pendingNav; pendingNav = null; clearTimeout(pendingT); pushChain(p.tgt, p.k); }
  else if (!history.state?.nav) initHistory();
  renderTop();
});
// Endereço digitado à mão (o que não passou pelo nav): encaixa na hierarquia.
window.addEventListener('hashchange', () => {
  if (history.state?.nav) return;
  const h = normHash(location.hash);
  history.replaceState(entry(chainFor(h, [{ h: '#inicio' }])), '', h); renderTop();
});
// Links internos (#...) navegam pela hierarquia.
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]');
  if (!a || e.defaultPrevented || a.getAttribute('href').length < 2) return;
  e.preventDefault(); nav(a.getAttribute('href'));
});
// A janela do livro é um degrau do caminho: o voltar fecha a janela.
function bookEntry(isbn) {
  if (restoringBook) return;
  const cur = curChain(), top = cur[cur.length - 1];
  if ($('#dlg-book').open && top.b) {
    if (top.b !== isbn) history.replaceState(entry([...cur.slice(0, -1), { h: top.h, b: isbn }]), '', top.h);
    return;
  }
  saveScroll(cur);
  history.pushState(entry([...cur, { h: top.h, b: isbn }]), '', top.h);
}
function closeBook() { if (curChain().at(-1)?.b) history.back(); else $('#dlg-book').close(); }
// Depois de salvar a edição, volta para a lista de onde o livro foi aberto.
function leaveEdit(isbn) {
  const cur = curChain();
  let i = cur.length - 2; while (i >= 0 && (cur[i].b || cur[i].h === '#editar')) i--;
  if (i < 0) { nav('#catalogo'); return; }
  renameAnchor(cur[i].h, 'data-isbn', isbn, true);
  history.go(-(cur.length - 1 - i));
}

/* Posição na lista: ao sair de uma página guarda a rolagem e o registro tocado;
   ao voltar, rola até esse registro (mesmo que a lista tenha mudado de ordem). */
const anchors = new Map();
let lastTap = null;
const REC = '[data-isbn],[data-author],[data-pub]';
for (const ev of ['click', 'keydown']) document.addEventListener(ev, e => { const r = e.target.closest?.(REC); if (r) lastTap = r; }, true);
function recSel(el) {
  for (const a of ['data-isbn', 'data-author', 'data-pub']) if (el.hasAttribute(a)) return `[${a}="${CSS.escape(el.getAttribute(a))}"]`;
  return null;
}
function saveScroll(cur) {
  const top = cur[cur.length - 1]; if (!top || top.b) return;
  const view = document.querySelector('.view.active'); if (!view) return;
  const el = lastTap && lastTap.isConnected && view.contains(lastTap) ? lastTap : null;
  anchors.set(top.h, { y: scrollY, view: view.id, sel: el && recSel(el), top: el ? el.getBoundingClientRect().top : 0 });
}
function renameAnchor(h, attr, val, flash) {
  const a = anchors.get(h); if (!a) return;
  a.sel = `[${attr}="${CSS.escape(val)}"]`; a.flash = flash;
}
function restoreScroll(h) {
  const a = anchors.get(normHash(h));
  const place = () => {
    let y = a ? a.y : 0;
    const el = a?.sel && document.querySelector(`#${a.view} ${a.sel}`);
    if (el && el.getClientRects().length) y = el.getBoundingClientRect().top + scrollY - Math.max(60, Math.min(a.top, innerHeight - 160));
    window.scrollTo({ top: Math.max(0, y), behavior: 'instant' });
    return el;
  };
  const el = place();
  if (a) requestAnimationFrame(place);
  if (el && a.flash) { a.flash = false; el.classList.remove('rec-flash'); void el.offsetWidth; el.classList.add('rec-flash'); }
}

/* ---------- Eventos ---------- */
$('#btn-back').onclick = goUp;
$('#btn-menu').onclick = () => $('#dlg-menu').showModal();
$('#dlg-menu').addEventListener('click', e => { if (e.target === $('#dlg-menu')) $('#dlg-menu').close(); });
$('#btn-search').onclick = () => { go('#catalogo'); setTimeout(() => $('#search').focus(), 50); };
$('#btn-reload').onclick = () => { $('#dlg-menu').close(); loadAll(); toast('Atualizando…'); };
document.querySelectorAll('.seg [data-shelf]').forEach(t => t.onclick = () => { setShelf(t.dataset.shelf); syncPager(true); });
// Deslizar o dedo para o lado troca entre Lendo, Quero ler e Já li.
let pagerT;
$('#home-pager').addEventListener('scroll', () => {
  clearTimeout(pagerT);
  pagerT = setTimeout(() => {
    const pg = $('#home-pager'), i = Math.round(pg.scrollLeft / pg.clientWidth);
    const k = Object.keys(SHELVES)[i]; if (k && k !== homeShelf) setShelf(k);
    fitPager();
  }, 90);
}, { passive: true });
$('#home-pager').addEventListener('click', e => {
  const a = e.target.closest('[data-all]'); if (!a) return;
  $('#f-status').value = { lendo: 'lendo', quero: 'quero', lidos: 'lido' }[a.dataset.all];
  saveFilters(); go('#catalogo');
});
window.addEventListener('resize', () => syncPager(false));
const openCard = e => {
  const c = e.target.closest('.bk'); if (!c) return;
  if (selecting && c.closest('#book-list')) { toggleSel(c.dataset.isbn); return; }
  openBook(c.dataset.isbn);
};

/* ---------- Seleção e edição em lote ---------- */
let selecting = false, listShown = [];
const selected = new Set();
// Um card de obra em volumes representa todos os volumes.
const booksOf = isbn => { const b = state.livros.find(x => x.isbn === isbn); return !b ? [] : isBox(b) ? [b, ...boxItems(b)] : isVol(b) ? workVolumes(b) : [b]; };
function markSelection() {
  document.querySelectorAll('#book-list .bk').forEach(c => c.classList.toggle('sel', selected.has(c.dataset.isbn)));
  const n = [...selected].reduce((t, i) => t + booksOf(i).length, 0);
  $('#sel-count').textContent = n === 1 ? '1 livro selecionado' : `${n} livros selecionados`;
  $('#sel-edit').disabled = !n; $('#sel-read').disabled = !n;
}
function setSelecting(on) {
  selecting = on; selected.clear();
  $('#book-list').classList.toggle('selecting', on);
  $('#sel-bar').classList.toggle('hidden', !on);
  $('#btn-select').textContent = on ? 'Cancelar' : 'Selecionar';
  markSelection();
}
function toggleSel(isbn) { selected.has(isbn) ? selected.delete(isbn) : selected.add(isbn); markSelection(); }
$('#btn-select').onclick = () => setSelecting(!selecting);
$('#sel-all').onclick = () => {
  const all = listShown.every(b => selected.has(b.isbn));
  listShown.forEach(b => all ? selected.delete(b.isbn) : selected.add(b.isbn)); markSelection();
};
$('#sel-edit').onclick = () => {
  const books = [...selected].flatMap(booksOf);
  if (!books.length) return;
  $('#form-batch').reset(); fillDatalists();
  const locs = [...new Set(books.map(b => b.localizacao || '(sem local)'))];
  $('#batch-info').textContent = `${books.length} ${books.length === 1 ? 'livro' : 'livros'}` + (locs.length <= 3 ? ` · hoje em: ${locs.join(', ')}` : '');
  $('#dlg-batch').showModal();
};
$('#dlg-batch').addEventListener('close', async () => {
  if ($('#dlg-batch').returnValue !== 'save') return;
  const f = $('#form-batch'), changes = {};
  for (const el of f.elements) if (el.name && el.value.trim()) changes[el.name] = fixCaps(el.name, el.value.trim());
  if (!Object.keys(changes).length) { toast('Nada para alterar'); return; }
  const books = [...selected].flatMap(booksOf).filter(b => Object.entries(changes).some(([k, v]) => (b[k] || '') !== v));
  const { ok, fail } = await saveMany(books, b => ({ ...b, ...changes }));
  persist(); setSelecting(false); render();
  toast(fail ? `⚠️ ${ok} salvos, ${fail} com erro. Tente de novo.` : `${ok} ${ok === 1 ? 'livro atualizado' : 'livros atualizados'} ✔️`, 4000);
});
// Salva os livros um a um na planilha, mostrando o andamento.
async function saveMany(books, change) {
  let ok = 0, fail = 0;
  for (const b of books) {
    toast(`Salvando ${ok + fail + 1} de ${books.length}…`, 60000);
    try {
      const saved = await api('saveBook', { book: change(b) });
      const i = state.livros.findIndex(x => x.isbn === saved.isbn);
      if (i >= 0) state.livros[i] = { ...state.livros[i], ...saved };
      ok++;
    } catch (e) { fail++; }
  }
  return { ok, fail };
}
/* Já li em lote. Um box selecionado vale pelos livros dentro dele (o box em si não conta,
   como em Já li / Quero ler); só um box ainda sem livros cadastrados é marcado ele mesmo. */
const readTargets = () => [...new Set([...selected].flatMap(i => {
  const b = state.livros.find(x => x.isbn === i);
  if (b && isBox(b)) { const its = boxItems(b); return its.length ? its : [b]; }
  return booksOf(i);
}))];
$('#sel-read').onclick = () => {
  const books = readTargets();
  if (!books.length) return;
  const done = books.filter(readByMe).length, rest = books.length - done;
  const nL = n => `${n} ${n === 1 ? 'livro' : 'livros'}`;
  $('#read-info').textContent = `${nL(books.length)}` + (done ? ` · ${done === books.length ? (done === 1 ? 'já estava' : 'todos já estavam') : done + ' já ' + (done === 1 ? 'estava' : 'estavam')} como lido${done === 1 ? '' : 's'}` : '');
  $('#read-date').value = today();
  $('#read-save').textContent = rest ? `Marcar ${rest} como lido${rest === 1 ? '' : 's'}` : 'Nada a marcar';
  $('#read-save').disabled = !rest;
  $('#read-undo').classList.toggle('hidden', !done);
  $('#dlg-read').showModal();
};
$('#dlg-read').addEventListener('close', async () => {
  const how = $('#dlg-read').returnValue;
  if (how !== 'read' && how !== 'unread') return;
  const data = $('#read-date').value, me = myName();
  const books = readTargets().filter(b => how === 'read' ? !readByMe(b) : readByMe(b));
  if (!books.length) return;
  const { ok, fail } = await saveMany(books, b => {
    const readers = parseReaders(b.leituras).filter(r => norm(r.nome) !== norm(me));
    if (how === 'read') readers.push({ nome: me, data, lendo: false, quero: false });
    return { ...b, leituras: formatReaders(readers) };
  });
  persist(); setSelecting(false); render();
  const nL = n => `${n} ${n === 1 ? 'livro' : 'livros'}`;
  toast(fail ? `⚠️ ${ok} salvos, ${fail} com erro. Tente de novo.` : how === 'read' ? `${nL(ok)} em Já li ✔️` : `${nL(ok)} fora de Já li ✔️`, 4000);
});
['#home-pager', '#book-list', '#shelf-list'].forEach(id => {
  $(id).addEventListener('click', openCard);
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') openCard(e); });
});
$('#dlg-book').addEventListener('click', e => {
  const vb = e.target.closest('[data-vol]'); if (vb) { stepVolume(+vb.dataset.vol); return; }
  const av = e.target.closest('[data-addvol]'); if (av) { addVolume(av.dataset.addvol); return; }
  const ob = e.target.closest('[data-openisbn]'); if (ob) { openBook(ob.dataset.openisbn); $('#dlg-book').scrollTop = 0; return; }
  const bs = e.target.closest('[data-boxstep]'); if (bs) { stepBox(+bs.dataset.boxstep); return; }
  if (e.target.closest('[data-addbox]')) { addToBox(state.current); return; }
  if (e.target.closest('[data-close]')) $('#dlg-book').close();
  const m = e.target.closest('[data-mark]');
  if (m) { const b = state.current; const cur = readingByMe(b) ? 'lendo' : wantByMe(b) ? 'quero' : readByMe(b) ? 'lido' : '';
    markMine(b, m.dataset.mark === cur ? 'nada' : m.dataset.mark); }
  const f = e.target.closest('.flip'); if (f) f.classList.toggle('flipped');
  if (e.target.closest('[data-lend]')) {
    const p = $('#lend-panel'); p.classList.toggle('hidden');
    if (!p.classList.contains('hidden')) setTimeout(() => { p.scrollIntoView({ behavior: 'smooth', block: 'start' }); const i = $('#form-lend').elements.pessoa; if (!$('#form-lend').classList.contains('hidden')) i.focus({ preventScroll: true }); }, 50);
  }
  const r = e.target.closest('[data-return]'); if (r) returnLoan(r.dataset.return).then(() => openBook(state.current.isbn));
  const dv = e.target.closest('[data-devolver]'); if (dv) devolverPego(dv.dataset.devolver);
});
$('#btn-scan').onclick = startScan;
$('#cam-idle').onclick = startScan;
$('#btn-switch').onclick = switchCamera;
$('#file-barcode').onchange = e => { if (e.target.files[0]) scanFile(e.target.files[0]); e.target.value = ''; };
$('#file-cover').onchange = e => { if (e.target.files[0]) uploadCover(e.target.files[0]); e.target.value = ''; };
$('#btn-crop-cover').onclick = openCoverCrop;
$('#crop-rotate').onclick = () => { if (!crop.img) return; crop.rot = (crop.rot + 90) % 360; drawCropStage(true); };
$('#crop-full').onclick = () => { if (!crop.img) return; crop.box = { x: 0, y: 0, w: crop.W, h: crop.H }; placeCropBox(); };
$('#crop-ok').onclick = () => {
  if (!crop.img) return;
  let out; try { out = cropResult(); } catch { toast('⚠️ Este site não deixa recortar a imagem. Tente fotografar a capa.'); return; }
  $('#dlg-crop').close(); sendCover(out);
};
$('#dlg-crop').addEventListener('close', () => { crop.src = null; });
$('#btn-find-cover').onclick = () => openImgPicker('capa', $('#form-book').elements.titulo.value || 'Livro');
$('#cover-options').onclick = e => {
  const u = e.target.dataset?.url; if (!u) return;
  $('#form-book').elements.capa.value = u; $('#cover-preview').src = u;
  [...$('#cover-options').querySelectorAll('img')].forEach(i => i.classList.toggle('sel', i === e.target));
};
$('#form-isbn').onsubmit = e => { e.preventDefault(); handleIsbn($('#isbn-input').value); };
$('#form-title').onsubmit = e => { e.preventDefault(); $('#title-input').blur(); runTitleSearch(); };
$('#title-results').onclick = e => { const b = e.target.closest('[data-isbn]'); if (!b) return;
  $('#title-results').innerHTML = ''; handleIsbn(b.dataset.isbn); };
$('#form-old').onsubmit = e => { e.preventDefault(); document.activeElement?.blur(); runOldSearch(); };
$('#btn-old-manual').onclick = () => fillOldBook();
$('#old-results').onclick = e => {
  if (e.target.closest('[data-old-manual]')) { fillOldBook(); return; }
  if (e.target.closest('[data-old-back]')) { runOldSearch(); return; }
  const b = e.target.closest('[data-old]'); if (!b) return;
  const r = oldResults[+b.dataset.old]; if (!r) return;
  if (r.tipo === 'obra') { showEditions(r); return; }
  if (r.isbn) { $('#old-results').innerHTML = ''; handleIsbn(r.isbn); return; }
  fillOldBook(r);
};
$('#form-book').onsubmit = saveBook;
$('#form-book').addEventListener('change', e => { const el = e.target; if (TITLE_FIELDS.has(el.name) || TEXT_FIELDS.has(el.name)) el.value = fixCaps(el.name, el.value); });
$('#f-isvol').onchange = e => {
  const f = $('#form-book'), on = e.target.checked;
  $('#vol-fields').classList.toggle('hidden', !on);
  if (on && !f.elements.obra.value) { f.elements.obra.value = f.elements.titulo.value; if (!f.elements.volume.value) f.elements.volume.value = '1'; f.elements.obra.focus(); }
};
$('#f-isbox').onchange = () => { fillBoxSelect(pendingBox || ''); syncBoxFields(); };
$('#f-boxrole').onchange = () => {
  syncBoxFields();
  if ($('#f-boxrole').value === 'box' && $('#f-isvol').checked) { $('#f-isvol').checked = false; $('#vol-fields').classList.add('hidden'); }
};
$('#box-banner').onclick = e => { if (e.target.closest('[data-boxstop]')) { pendingBox = null; showBoxBanner(); } };
$('#btn-cancel').onclick = () => isEdit() ? goUp() : resetAdd();
function setPegoFields(val) {
  const on = !!String(val || '').trim();
  $('#f-ispego').checked = on;
  $('#pego-fields').classList.toggle('hidden', !on);
  if (on) {
    const quem = pegoQuem({ pego_por: val }), sel = $('#f-pegopor');
    if (quem && ![...sel.options].some(o => o.value === quem)) sel.add(new Option(quem));
    sel.value = quem || myName();
  }
  $('#f-dono-lbl').textContent = on ? 'Dono (de quem pegamos)' : 'Dono';
  for (const id of ['#f-exemplares', '#readers-h', '#readers-fs']) $(id).classList.toggle('hidden', on);
}
$('#f-ispego').onchange = e => {
  const f = $('#form-book'), on = e.target.checked;
  if (on && !$('#f-pegopor').value) $('#f-pegopor').value = myName();
  setPegoFields(on ? $('#f-pegopor').value || myName() : '');
  if (on && !findBook(f.elements.isbn.value) && norm(f.elements.dono.value) === norm(DONO_PADRAO)) f.elements.dono.value = '';
  if (!on && !f.elements.dono.value && !findBook(f.elements.isbn.value)) f.elements.dono.value = DONO_PADRAO;
  if (on) f.elements.dono.focus();
};
$('#pego-list').onclick = e => { const i = e.target.closest('[data-devolver]')?.dataset.devolver; if (i) { e.stopPropagation(); devolverPego(i); } };
$('#btn-add-pego').onclick = () => { pendingPego = true; go('#adicionar'); pendingPego = true; toast('Escaneie ou digite o ISBN do livro pego emprestado.'); };
$('#search').oninput = render;
const saveFilters = () => {
  const fs = filterState();
  for (const id of ['f-autor', 'f-genero', 'f-local', 'f-dono', 'f-status', 'f-sort', 'f-recent', 'f-group']) fs[id] = $('#' + id).value;
  localStorage.setItem('livros.filtros', JSON.stringify(fs)); render();
};
['f-autor', 'f-genero', 'f-local', 'f-dono', 'f-status', 'f-sort', 'f-recent', 'f-group'].forEach(id => $('#' + id).onchange = saveFilters);
$('#f-dir').onclick = () => { const fs = filterState(); fs.dir = fs.dir === 'desc' ? 'asc' : 'desc'; localStorage.setItem('livros.filtros', JSON.stringify(fs)); render(); };
$('#f-clear').onclick = () => {
  ['f-autor', 'f-genero', 'f-local', 'f-dono', 'f-status', 'f-recent'].forEach(id => $('#' + id).value = ''); saveFilters();
};
$('#btn-i-read').onclick = iRead;
$('#btn-i-reading').onclick = iReading;
$('#btn-i-want').onclick = iWant;
$('#btn-add-reader').onclick = () => addReaderRow().querySelector('input').focus();
$('#show-returned').onchange = render;
$('#loan-list').onclick = e => { const id = e.target.closest('[data-return]')?.dataset.return; if (id) { e.stopPropagation(); returnLoan(id); } };
$('#form-lend').onsubmit = lend;
$('#btn-close').onclick = closeBook;
// Esc fecha a janela do livro pelo histórico, como o voltar.
$('#dlg-book').addEventListener('cancel', e => { e.preventDefault(); closeBook(); });
$('#btn-edit').onclick = () => {
  $('#dlg-book').close();
  $('#lookup-status').textContent = ''; fillForm(state.current); go('#editar');
};
$('#btn-delete').onclick = async () => {
  const b = state.current;
  if (!confirm(isBox(b) ? `Excluir o box "${b.titulo}"? Os livros dele continuam no catálogo.` : `Excluir "${b.titulo}" do acervo?`)) return;
  try {
    await api('deleteBook', { isbn: b.isbn });
    state.livros = state.livros.filter(x => x.isbn !== b.isbn);
    persist(); render(); closeBook(); toast('Livro excluído');
  } catch (e) { toast('⚠️ ' + e.message); }
};
/* ---------- Tema claro/escuro ---------- */
const darkNow = () => (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
function syncTheme() {
  const dark = darkNow();
  $('#theme-ic').setAttribute('href', dark ? '#i-sun' : '#i-moon');
  $('#theme-label').textContent = dark ? 'Tema claro' : 'Tema escuro';
  document.querySelectorAll('meta[name=theme-color]').forEach(m => m.content = dark ? '#1e1b17' : '#f4ecd8');
}
$('#btn-theme').onclick = () => {
  const t = darkNow() ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('livros.tema', t);
  syncTheme();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', syncTheme);
syncTheme();
$('#img-go').onclick = runImgSearch;
$('#img-q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); runImgSearch(); } };
$('#img-use').onclick = () => { const u = $('#img-url').value.trim(); if (/^https?:\/\//i.test(u)) chooseImg(u); else toast('Cole um endereço que comece com https://'); };
$('#img-reset').onclick = () => chooseImg('');
$('#dlg-img').addEventListener('close', () => { pickCtx = null; });
$('#hello').onclick = () => openConfig();
$('#btn-config').onclick = () => { $('#dlg-menu').close(); openConfig(); };
$('#dlg-config').addEventListener('close', () => {
  if ($('#dlg-config').returnValue !== 'save') return;
  const f = $('#form-config');
  localStorage.setItem('livros.cfg', JSON.stringify({ url: f.elements.url.value.trim(), token: f.elements.token.value, nome: f.elements.nome.value.trim() || 'Alfredo' }));
  showWho();
  loadAll();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (!history.state?.nav) initHistory();
renderTop();
showWho();
loadAll();
if (!ready()) setTimeout(openConfig, 300);
