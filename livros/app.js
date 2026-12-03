'use strict';

/* ---------- Estado e utilidades ---------- */
const $ = (s, el = document) => el.querySelector(s);
const state = { livros: [], emprestimos: [], current: null };
const cfg = () => JSON.parse(localStorage.getItem('livros.cfg') || '{}');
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
  if (!url) { openConfig(); throw new Error('Configure o endereço da planilha'); }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // evita preflight CORS
    body: JSON.stringify({ token, action, ...payload })
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'Erro na planilha');
  return json.data;
}

async function loadAll() {
  const cached = localStorage.getItem('livros.cache');
  if (cached) Object.assign(state, JSON.parse(cached));
  render();
  if (!cfg().url) return;
  try {
    const data = await api('list');
    state.livros = data.livros; state.emprestimos = data.emprestimos;
    if (data.livros.length && !('leituras' in data.livros[0]))
      toast('⚠️ Atualize o script da planilha para salvar dono, gênero e leituras.', 6000);
    localStorage.setItem('livros.cache', JSON.stringify({ livros: state.livros, emprestimos: state.emprestimos }));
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
  const cand = [book.capa, ...extra,
    `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`,
    amazonCover(isbn)];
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
  if (!cfg().url) { serverDiag = 'script não configurado (⚙️)'; return []; }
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

/* ---------- Leitores ---------- */
const myName = () => (cfg().nome || 'Alfredo').trim();
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
// "Alfredo (2026-11-20); Maria" <-> [{nome, data}]
function parseReaders(txt) {
  return String(txt || '').split(';').map(x => x.trim()).filter(Boolean).map(x => {
    const m = x.match(/^(.*?)\s*(?:\((\d{4}-\d{2}-\d{2})?\))?$/);
    return { nome: (m ? m[1] : x).trim(), data: m && m[2] || '' };
  });
}
const formatReaders = list => list.filter(r => r.nome).map(r => r.data ? `${r.nome} (${r.data})` : r.nome).join('; ');
const readByMe = b => parseReaders(b.leituras).some(r => norm(r.nome) === norm(myName()));
const myReadDate = b => (parseReaders(b.leituras).find(r => norm(r.nome) === norm(myName())) || {}).data;

function addReaderRow(r = { nome: '', data: '' }) {
  const div = document.createElement('div'); div.className = 'reader-row';
  div.innerHTML = `<input type="text" placeholder="Nome" list="dl-leitor" value="${esc(r.nome)}">
    <input type="date" value="${esc(r.data)}"><button type="button" aria-label="Remover">✕</button>`;
  div.querySelector('button').onclick = () => div.remove();
  $('#readers').appendChild(div);
  return div;
}
function readersFromForm() {
  return [...document.querySelectorAll('#readers .reader-row')].map(d => ({
    nome: d.querySelector('[type=text]').value.trim(), data: d.querySelector('[type=date]').value }));
}
function iRead() {
  const rows = [...document.querySelectorAll('#readers .reader-row')];
  const mine = rows.find(d => norm(d.querySelector('[type=text]').value) === norm(myName()));
  const row = mine || addReaderRow({ nome: myName(), data: '' });
  const d = row.querySelector('[type=date]'); if (!d.value) d.value = today();
}

function fillDatalists() {
  const uniq = arr => [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const fill = (id, vals) => $(id).innerHTML = uniq(vals).map(v => `<option value="${esc(v)}">`).join('');
  fill('#dl-genero', state.livros.map(b => b.genero));
  fill('#dl-dono', [myName(), ...state.livros.map(b => b.dono)]);
  fill('#dl-local', state.livros.map(b => b.localizacao));
  fill('#dl-leitor', [myName(), ...state.livros.flatMap(b => parseReaders(b.leituras).map(r => r.nome))]);
}

/* ---------- Formulário do livro ---------- */
function fillForm(book) {
  const f = $('#form-book');
  for (const el of f.elements) if (el.name) el.value = book[el.name] ?? '';
  if (!book.dono && !state.livros.some(b => b.isbn === book.isbn)) f.elements.dono.value = myName();
  if (!book.genero && book.assuntos) f.elements.genero.value = book.assuntos.split(';')[0].trim();
  $('#readers').innerHTML = '';
  parseReaders(book.leituras).forEach(r => addReaderRow(r));
  fillDatalists();
  $('#cover-preview').src = book.capa || PLACEHOLDER;
  showCoverOptions(book._covers || []);
  f.classList.remove('hidden');
  f.scrollIntoView({ behavior: 'smooth' });
}

async function handleIsbn(raw) {
  const isbn = normalizeIsbn(raw);
  if (!isbn) { toast('ISBN inválido: ' + raw); return; }
  await stopScan();
  $('#isbn-input').value = isbn;
  const existing = state.livros.find(b => b.isbn === isbn);
  if (existing) {
    $('#lookup-status').textContent = 'Este livro já está no acervo. Você pode editar os dados.';
    fillForm(existing); return;
  }
  fillForm({ isbn });
  fillForm(await lookup(isbn));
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
  $('#ver').textContent = 'v8 · ' + ('BarcodeDetector' in window ? 'nativo' : 'biblioteca');
  if (!navigator.mediaDevices?.getUserMedia) { scanStatus('Este navegador não dá acesso à câmera. Use "Foto do código".'); return; }
  $('#btn-scan').textContent = '⏹️ Parar';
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
  $('#cam-box').classList.remove('hidden');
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
  const v = $('#cam'); v.srcObject = null; $('#cam-box').classList.add('hidden'); $('#btn-switch').classList.add('hidden');
  if (scanner) {
    try { if (scanner.isScanning) await scanner.stop(); scanner.clear(); } catch { }
    scanner = null;
  }
  $('#btn-scan').textContent = '📷 Escanear código';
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
function uploadCover(file) {
  coverUpload = (async () => {
    const f = $('#form-book'); const isbn = f.elements.isbn.value;
    const status = $('#lookup-status');
    try {
      const dataUrl = await resizeImage(file);
      $('#cover-preview').src = dataUrl;
      status.textContent = 'Enviando a foto da capa para o seu Google Drive…';
      const { url } = await api('uploadCover', { isbn, dataUrl });
      f.elements.capa.value = url;
      // Livro já cadastrado: grava a capa na planilha na hora.
      const existing = state.livros.find(b => b.isbn === isbn);
      if (existing) {
        const saved = await api('saveBook', { book: { ...existing, capa: url } });
        Object.assign(existing, saved); persist(); render();
        status.textContent = 'Foto da capa salva na planilha ✔️';
      } else status.textContent = 'Foto da capa enviada ✔️ Agora toque em "Salvar na planilha".';
    } catch (e) { status.textContent = '⚠️ Não consegui salvar a foto: ' + e.message; }
    finally { coverUpload = null; }
  })();
}

/* ---------- Salvar / excluir ---------- */
async function saveBook(ev) {
  ev.preventDefault();
  const f = ev.target; const book = {};
  const btn = f.querySelector('[type=submit]'); btn.disabled = true;
  if (coverUpload) { $('#lookup-status').textContent = 'Aguardando o envio da foto…'; await coverUpload; }
  f.elements.leituras.value = formatReaders(readersFromForm());
  for (const el of f.elements) if (el.name) book[el.name] = el.value.trim();
  try {
    const saved = await api('saveBook', { book });
    const i = state.livros.findIndex(b => b.isbn === saved.isbn);
    if (i >= 0) state.livros[i] = saved; else state.livros.push(saved);
    persist(); render(); toast('Livro salvo na planilha ✔️');
    resetAdd();
  } catch (e) { toast('⚠️ ' + e.message); } finally { btn.disabled = false; }
}
function resetAdd() {
  $('#form-book').classList.add('hidden'); $('#form-book').reset();
  $('#isbn-input').value = ''; $('#lookup-status').textContent = '';
}
const persist = () => localStorage.setItem('livros.cache', JSON.stringify({ livros: state.livros, emprestimos: state.emprestimos }));

/* ---------- Renderização ---------- */
const openLoan = isbn => state.emprestimos.find(l => l.isbn === isbn && !l.data_devolucao);
const isLate = l => l.devolver_ate && !l.data_devolucao && l.devolver_ate < today();

const splitAuthors = a => String(a || '').split(';').map(x => x.trim()).filter(Boolean);
const filterState = () => JSON.parse(localStorage.getItem('livros.filtros') || '{}');

function fillSelect(sel, values, label) {
  const cur = sel.value || filterState()[sel.id] || '';
  const uniq = [...new Set(values.map(v => String(v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  sel.innerHTML = `<option value="">${label}</option>` + uniq.map(v => `<option>${esc(v)}</option>`).join('') +
    (values.some(v => !String(v || '').trim()) ? '<option value="__vazio">(sem informação)</option>' : '');
  sel.value = [...sel.options].some(o => o.value === cur) ? cur : '';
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
  $('#f-dir').textContent = dir === 1 ? '⬆️ Crescente' : '⬇️ Decrescente';

  const q = norm($('#search').value);
  const fa = $('#f-autor').value, fg = $('#f-genero').value, fl = $('#f-local').value,
        fd = $('#f-dono').value, st = $('#f-status').value, sortBy = $('#f-sort').value || 'titulo';
  const match = (val, f) => !f || (f === '__vazio' ? !String(val || '').trim() : String(val || '').trim() === f);
  const list = L.filter(b =>
      (!q || norm([b.titulo, b.subtitulo, b.autores, b.editora, b.isbn, b.assuntos, b.genero, b.localizacao, b.dono, b.leituras].join(' ')).includes(q)) &&
      (!fa || (fa === '__vazio' ? !splitAuthors(b.autores).length : splitAuthors(b.autores).includes(fa))) &&
      match(b.genero, fg) && match(b.localizacao, fl) && match(b.dono, fd) &&
      (!st || (st === 'lido' && readByMe(b)) || (st === 'naolido' && !readByMe(b)) ||
              (st === 'emprestado' && openLoan(b.isbn)) || (st === 'disponivel' && !openLoan(b.isbn))))
    .sort((a, b) => {
      const va = String(a[sortBy] || ''), vb = String(b[sortBy] || '');
      if (!va && vb) return 1; if (va && !vb) return -1;   // vazios no fim
      const c = sortBy === 'ano' ? (+va || 0) - (+vb || 0) : va.localeCompare(vb, 'pt-BR', { sensitivity: 'base' });
      return (c || (a.titulo || '').localeCompare(b.titulo || '', 'pt-BR')) * dir;
    });
  const nf = [fa, fg, fl, fd, st].filter(Boolean).length;
  $('#filter-count').textContent = nf; $('#filter-count').classList.toggle('hidden', !nf);
  $('#list-count').textContent = `${list.length} de ${L.length} livros`;
  $('#book-list').innerHTML = list.map(b => {
    const l = openLoan(b.isbn);
    return `<li data-isbn="${esc(b.isbn)}">
      <img src="${esc(b.capa || PLACEHOLDER)}" alt="" loading="lazy">
      <div><div class="t">${esc(b.titulo)}</div><div class="muted">${esc(b.autores)}</div>
      <div class="muted">${esc(b.editora)} ${esc(b.ano)}${b.genero ? ' · ' + esc(b.genero) : ''}</div>
      ${b.localizacao ? `<div class="muted">📍 ${esc(b.localizacao)}</div>` : ''}
      ${readByMe(b) ? `<span class="badge read">✔️ Lido${myReadDate(b) ? ' em ' + fmtDate(myReadDate(b)) : ''}</span> ` : ''}
      ${l ? `<span class="badge ${isLate(l) ? 'late' : ''}">Emprestado a ${esc(l.pessoa)}</span>` : ''}</div></li>`;
  }).join('');

  const showAll = $('#show-returned').checked;
  const loans = state.emprestimos.filter(l => showAll || !l.data_devolucao)
    .sort((a, b) => (b.data_emprestimo || '').localeCompare(a.data_emprestimo || ''));
  $('#loan-list').innerHTML = loans.length ? loans.map(l => `<li>
      <div><b>${esc(l.titulo)}</b></div>
      <div>👤 ${esc(l.pessoa)} ${l.contato ? '· ' + esc(l.contato) : ''}</div>
      <div class="muted">Emprestado em ${fmtDate(l.data_emprestimo)}${l.devolver_ate ? ' · devolver até ' + fmtDate(l.devolver_ate) : ''}</div>
      ${l.data_devolucao ? `<span class="badge">Devolvido em ${fmtDate(l.data_devolucao)}</span>`
        : `${isLate(l) ? '<span class="badge late">Atrasado</span>' : ''}
           <div class="row"><button data-return="${esc(l.id)}" class="primary">✔️ Marcar devolução</button></div>`}
    </li>`).join('') : '<p class="muted">Nenhum empréstimo em aberto.</p>';
}

function openBook(isbn) {
  const b = state.livros.find(x => x.isbn === isbn); if (!b) return;
  state.current = b;
  const l = openLoan(isbn);
  const hist = state.emprestimos.filter(x => x.isbn === isbn);
  $('#dlg-book-body').innerHTML = `<div class="head"><img class="cover" src="${esc(b.capa || PLACEHOLDER)}" alt="">
    <div><h3>${esc(b.titulo)}</h3><div>${esc(b.subtitulo)}</div><div class="muted">${esc(b.autores)}</div>
    <div class="muted">${esc(b.editora)} · ${esc(b.ano)} · ${esc(b.paginas)} p.</div>
    <div class="muted">ISBN ${esc(b.isbn)}${b.localizacao ? ' · 📍 ' + esc(b.localizacao) : ''}</div>
    ${b.genero ? `<div class="muted">Gênero: ${esc(b.genero)}</div>` : ''}
    ${b.dono ? `<div class="muted">Dono: ${esc(b.dono)}</div>` : ''}</div></div>
    ${readByMe(b) ? `<p class="badge read">✔️ Você leu${myReadDate(b) ? ' em ' + fmtDate(myReadDate(b)) : ''}</p>`
      : `<p><button type="button" id="btn-mark-read" class="small">✔️ Marcar como lido por mim</button></p>`}
    ${b.leituras ? `<p class="muted">Leram: ${parseReaders(b.leituras).map(r => esc(r.nome) + (r.data ? ' (' + fmtDate(r.data) + ')' : '')).join(', ')}</p>` : ''}
    ${b.sinopse ? `<p>${esc(b.sinopse)}</p>` : ''}
    ${l ? `<p class="badge ${isLate(l) ? 'late' : ''}">Emprestado a ${esc(l.pessoa)} desde ${fmtDate(l.data_emprestimo)}</p>` : ''}
    ${hist.length ? `<p class="muted">Histórico: ${hist.map(h => esc(h.pessoa) + ' (' + fmtDate(h.data_emprestimo) + ')').join(', ')}</p>` : ''}`;
  const fl = $('#form-lend'); fl.reset(); fl.elements.data_emprestimo.value = today();
  fl.classList.toggle('hidden', !!l);
  const mr = $('#btn-mark-read'); if (mr) mr.onclick = () => markRead(b);
  $('#dlg-book').showModal();
}

async function markRead(b) {
  const readers = parseReaders(b.leituras).filter(r => norm(r.nome) !== norm(myName()));
  readers.push({ nome: myName(), data: today() });
  try {
    const saved = await api('saveBook', { book: { ...b, leituras: formatReaders(readers) } });
    Object.assign(b, saved); persist(); render(); openBook(b.isbn); toast('Marcado como lido ✔️');
  } catch (e) { toast('⚠️ ' + e.message); }
}

/* ---------- Empréstimos ---------- */
async function lend(ev) {
  ev.preventDefault();
  const f = ev.target; const b = state.current;
  const loan = { isbn: b.isbn, titulo: b.titulo };
  for (const el of f.elements) if (el.name) loan[el.name] = el.value.trim();
  try {
    state.emprestimos.push(await api('lend', { loan }));
    persist(); render(); $('#dlg-book').close(); toast('Empréstimo registrado ✔️');
  } catch (e) { toast('⚠️ ' + e.message); }
}
async function returnLoan(id) {
  try {
    const r = await api('returnLoan', { id, date: today() });
    const l = state.emprestimos.find(x => x.id === id); if (l) l.data_devolucao = r.data_devolucao;
    persist(); render(); toast('Devolução registrada ✔️');
  } catch (e) { toast('⚠️ ' + e.message); }
}

/* ---------- Configuração ---------- */
function openConfig() {
  const f = $('#form-config'); const c = cfg();
  f.elements.url.value = c.url || ''; f.elements.token.value = c.token || ''; f.elements.nome.value = c.nome || 'Alfredo';
  $('#dlg-config').showModal();
}

/* ---------- Eventos ---------- */
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + b.dataset.view));
  if (b.dataset.view !== 'add') stopScan();
});
$('#btn-scan').onclick = startScan;
$('#btn-switch').onclick = switchCamera;
$('#file-barcode').onchange = e => e.target.files[0] && scanFile(e.target.files[0]);
$('#file-cover').onchange = e => { if (e.target.files[0]) uploadCover(e.target.files[0]); e.target.value = ''; };
$('#btn-find-cover').onclick = searchCovers;
$('#cover-options').onclick = e => {
  const u = e.target.dataset?.url; if (!u) return;
  $('#form-book').elements.capa.value = u; $('#cover-preview').src = u;
  [...$('#cover-options').querySelectorAll('img')].forEach(i => i.classList.toggle('sel', i === e.target));
};
$('#form-isbn').onsubmit = e => { e.preventDefault(); handleIsbn($('#isbn-input').value); };
$('#form-book').onsubmit = saveBook;
$('#btn-cancel').onclick = resetAdd;
$('#search').oninput = render;
const saveFilters = () => {
  const fs = filterState();
  for (const id of ['f-autor', 'f-genero', 'f-local', 'f-dono', 'f-status', 'f-sort']) fs[id] = $('#' + id).value;
  localStorage.setItem('livros.filtros', JSON.stringify(fs)); render();
};
['f-autor', 'f-genero', 'f-local', 'f-dono', 'f-status', 'f-sort'].forEach(id => $('#' + id).onchange = saveFilters);
$('#f-dir').onclick = () => { const fs = filterState(); fs.dir = fs.dir === 'desc' ? 'asc' : 'desc'; localStorage.setItem('livros.filtros', JSON.stringify(fs)); render(); };
$('#f-clear').onclick = () => {
  ['f-autor', 'f-genero', 'f-local', 'f-dono', 'f-status'].forEach(id => $('#' + id).value = ''); saveFilters();
};
$('#btn-i-read').onclick = iRead;
$('#btn-add-reader').onclick = () => addReaderRow().querySelector('input').focus();
$('#show-returned').onchange = render;
$('#book-list').onclick = e => { const li = e.target.closest('li'); if (li) openBook(li.dataset.isbn); };
$('#loan-list').onclick = e => { const id = e.target.dataset?.return; if (id) returnLoan(id); };
$('#form-lend').onsubmit = lend;
$('#btn-close').onclick = () => $('#dlg-book').close();
$('#btn-edit').onclick = () => {
  $('#dlg-book').close(); document.querySelector('.tabs [data-view=add]').click();
  $('#lookup-status').textContent = 'Editando livro do acervo.'; fillForm(state.current);
};
$('#btn-delete').onclick = async () => {
  const b = state.current;
  if (!confirm(`Excluir "${b.titulo}" do acervo?`)) return;
  try {
    await api('deleteBook', { isbn: b.isbn });
    state.livros = state.livros.filter(x => x.isbn !== b.isbn);
    persist(); render(); $('#dlg-book').close(); toast('Livro excluído');
  } catch (e) { toast('⚠️ ' + e.message); }
};
$('#btn-config').onclick = openConfig;
$('#dlg-config').addEventListener('close', () => {
  if ($('#dlg-config').returnValue !== 'save') return;
  const f = $('#form-config');
  localStorage.setItem('livros.cfg', JSON.stringify({ url: f.elements.url.value.trim(), token: f.elements.token.value, nome: f.elements.nome.value.trim() || 'Alfredo' }));
  loadAll();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
loadAll();
if (!cfg().url) setTimeout(openConfig, 300);
