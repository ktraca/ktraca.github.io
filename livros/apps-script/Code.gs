/**
 * Backend do Catálogo de Livros.
 * Cole este arquivo em Extensões > Apps Script da sua planilha,
 * defina TOKEN abaixo e publique como "App da Web"
 * (Executar como: Eu; Quem pode acessar: Qualquer pessoa).
 */

const TOKEN = 'TROQUE-POR-UMA-SENHA-LONGA';
// Uma chave para cada pessoa. Com a chave pessoal, o app já sabe quem está usando
// (as leituras ficam no nome dela; os empréstimos são da biblioteca toda e mostram quem emprestou). A chave TOKEN acima continua valendo.
const USUARIOS = {
  'TROQUE-PELA-CHAVE-DO-ALFREDO': 'Alfredo',
  'TROQUE-PELA-CHAVE-DA-MARINA': 'Marina'
};
// Login com email e senha (alternativa à chave). Nenhuma senha fica neste código:
// cada pessoa cria a sua no app (Configurações › Minha senha), entrando antes com a chave pessoal dela.
// Só quem tem uma chave pessoal (USUARIOS acima) consegue criar senha. A senha é guardada
// apenas como "hash" (embaralhada, sem volta) nas Propriedades do script.
const MAX_TENTATIVAS = 5;   // erros de senha seguidos; depois o email fica bloqueado por 15 minutos
const PASTA_CAPAS = 'Capas do catálogo de livros';
// Opcional: chave da API do Google Books (https://console.cloud.google.com > Credenciais).
const GOOGLE_BOOKS_KEY = '';
// Livrarias brasileiras com catálogo público (plataforma VTEX), consultadas por ISBN.
const LIVRARIAS = [
  { nome: 'Livrarias Curitiba', url: 'https://www.livrariascuritiba.com.br' },
  { nome: 'Martins Fontes', url: 'https://www.martinsfontespaulista.com.br' }
];

const ABA_LIVROS = 'Livros';
const ABA_EMPRESTIMOS = 'Empréstimos';
const COLS_LIVROS = ['isbn', 'titulo', 'subtitulo', 'autores', 'editora', 'ano', 'paginas',
  'assuntos', 'sinopse', 'capa', 'fonte', 'localizacao', 'notas', 'cadastrado_em',
  'dono', 'genero', 'leituras', 'obra', 'volume', 'volumes', 'exemplares', 'cdd', 'box', 'pego_por'];
const COLS_EMPRESTIMOS = ['id', 'isbn', 'titulo', 'pessoa', 'contato', 'data_emprestimo',
  'devolver_ate', 'data_devolucao', 'notas', 'por'];
const ABA_IMAGENS = 'Imagens';
const COLS_IMAGENS = ['tipo', 'nome', 'url'];

function doGet(e) {
  return handle_(e.parameter || {});
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { /* vazio */ }
  return handle_(body);
}

function handle_(req) {
  try {
    if (req.action === 'login') return json_({ ok: true, data: login_(req.email, req.senha) });
    const sessao = sessao_(req.token);
    const pessoal = req.token && !/^TROQUE-/.test(req.token) && Object.prototype.hasOwnProperty.call(USUARIOS, req.token);
    if (!sessao && !pessoal && req.token !== TOKEN) throw new Error('Chave inválida');
    const usuario = sessao ? sessao.nome : pessoal ? USUARIOS[req.token] : '';
    if (req.action === 'lookup') return json_({ ok: true, data: lookup_(String(req.isbn || '')) });
    if (req.action === 'logout') { if (sessao) props_().deleteProperty(sessao.chave); return json_({ ok: true, data: true }); }
    if (req.action === 'setPassword') return json_({ ok: true, data: definirSenha_(usuario, req.email, req.senha, sessao) });
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      return json_({ ok: true, data: route_(req, usuario) });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

/* ---------- Login com email e senha ---------- */
function props_() { return PropertiesService.getScriptProperties(); }
function hex_(bytes) { return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function sha_(texto) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8)); }
function hashSenha_(senha, sal) {
  let h = sha_(sal + ':' + senha);
  for (let i = 0; i < 2000; i++) h = sha_(sal + h + senha);
  return h;
}
function emailOk_(email) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email inválido');
  return email;
}
function aleatorio_() { return sha_(Utilities.getUuid() + Utilities.getUuid() + Date.now()); }
// Conta de cada pessoa: email -> { nome, sal, hash }
function contas_() {
  const all = props_().getProperties(), out = {};
  Object.keys(all).forEach(function (k) { if (k.indexOf('senha:') === 0) out[k.slice(6)] = JSON.parse(all[k]); });
  return out;
}
function emailDe_(nome) {
  const c = contas_();
  return Object.keys(c).filter(function (e) { return c[e].nome === nome; })[0] || '';
}
function sessao_(token) {
  if (!/^s\./.test(String(token || ''))) return null;
  const chave = 'sessao:' + sha_(token), v = props_().getProperty(chave);
  if (!v) throw new Error('Sessão encerrada. Entre de novo com email e senha.');
  const s = JSON.parse(v); s.chave = chave;
  return s;
}
function login_(email, senha) {
  email = emailOk_(email);
  const cache = CacheService.getScriptCache(), kF = 'falhas:' + email;
  const falhas = Number(cache.get(kF) || 0), geral = Number(cache.get('falhas:*') || 0);
  if (falhas >= MAX_TENTATIVAS || geral >= 30) throw new Error('Muitas tentativas erradas. Espere 15 minutos.');
  const conta = contas_()[email];
  if (!conta || hashSenha_(String(senha || ''), conta.sal) !== conta.hash) {
    cache.put(kF, String(falhas + 1), 900); cache.put('falhas:*', String(geral + 1), 900);
    throw new Error('Email ou senha incorretos');
  }
  cache.remove(kF);
  const token = 's.' + aleatorio_();
  props_().setProperty('sessao:' + sha_(token), JSON.stringify({ nome: conta.nome, email: email, criada: new Date().toISOString() }));
  return { token: token, usuario: conta.nome, email: email };
}
// Cria ou troca a senha de quem está usando (precisa da chave pessoal ou de já ter entrado com a senha).
function definirSenha_(usuario, email, senha, sessaoAtual) {
  if (!usuario) throw new Error('Para criar senha, entre com a sua chave pessoal (a chave geral não serve).');
  email = emailOk_(email);
  senha = String(senha || '');
  if (senha.length < 8) throw new Error('A senha precisa ter pelo menos 8 caracteres');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const p = props_(), all = p.getProperties(), c = contas_();
    if (c[email] && c[email].nome !== usuario) throw new Error('Este email já é de outra pessoa');
    // Uma conta por pessoa: troca de email apaga a antiga. Trocar a senha encerra as outras sessões dela.
    Object.keys(c).forEach(function (e) { if (c[e].nome === usuario) p.deleteProperty('senha:' + e); });
    Object.keys(all).forEach(function (k) {
      if (k.indexOf('sessao:') === 0 && (!sessaoAtual || k !== sessaoAtual.chave) && JSON.parse(all[k]).nome === usuario) p.deleteProperty(k);
    });
    const sal = aleatorio_();
    p.setProperty('senha:' + email, JSON.stringify({ nome: usuario, sal: sal, hash: hashSenha_(senha, sal) }));
    if (sessaoAtual) p.setProperty(sessaoAtual.chave, JSON.stringify({ nome: usuario, email: email, criada: new Date().toISOString() }));
  } finally { lock.releaseLock(); }
  return { usuario: usuario, email: email };
}

function route_(req, usuario) {
  switch (req.action) {
    case 'list':
      return { livros: readAll_(ABA_LIVROS, COLS_LIVROS),
               emprestimos: readAll_(ABA_EMPRESTIMOS, COLS_EMPRESTIMOS),
               imagens: readAll_(ABA_IMAGENS, COLS_IMAGENS),
               usuario: usuario,
               email: usuario ? emailDe_(usuario) : '' };
    case 'saveBook': return saveBook_(req.book);
    case 'deleteBook': return deleteRow_(ABA_LIVROS, COLS_LIVROS, 'isbn', req.isbn);
    case 'lend': if (usuario && req.loan) req.loan.por = usuario; return lend_(req.loan);
    case 'returnLoan': return returnLoan_(req.id, req.date);
    case 'uploadCover': return uploadCover_(req.isbn, req.dataUrl);
    case 'saveImage': return saveImage_(req.imagem);
    default: throw new Error('Ação desconhecida: ' + req.action);
  }
}

function sheet_(name, cols) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    // Tudo como texto: evita que o ISBN vire número e que as datas mudem de formato.
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
  }
  // Colunas novas em versões novas do app: garante que a aba tenha espaço para todas.
  if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
  return sh;
}

function readAll_(name, cols) {
  const sh = sheet_(name, cols);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const values = sh.getRange(2, 1, last - 1, cols.length).getDisplayValues();
  return values.map(r => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
}

function findRow_(sh, colIndex, value) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const vals = sh.getRange(2, colIndex + 1, last - 1, 1).getDisplayValues();
  for (let i = 0; i < vals.length; i++) if (String(vals[i][0]) === String(value)) return i + 2;
  return -1;
}

function saveBook_(book) {
  if (!book || !book.isbn) throw new Error('ISBN obrigatório');
  const sh = sheet_(ABA_LIVROS, COLS_LIVROS);
  const row = findRow_(sh, 0, book.isbn);
  if (!book.cadastrado_em) book.cadastrado_em = Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd');
  const values = [COLS_LIVROS.map(c => book[c] == null ? '' : String(book[c]))];
  if (row > 0) sh.getRange(row, 1, 1, COLS_LIVROS.length).setValues(values);
  else sh.appendRow(values[0]);
  return book;
}

// Imagem escolhida à mão para um autor, editora ou gênero. URL vazia apaga a escolha.
function saveImage_(img) {
  if (!img || !img.tipo || !img.nome) throw new Error('Tipo e nome obrigatórios');
  const sh = sheet_(ABA_IMAGENS, COLS_IMAGENS);
  const last = sh.getLastRow();
  const vals = last < 2 ? [] : sh.getRange(2, 1, last - 1, 2).getDisplayValues();
  const key = (t, n) => String(t) + '|' + String(n).trim().toLowerCase();
  const i = vals.findIndex(r => key(r[0], r[1]) === key(img.tipo, img.nome));
  if (!img.url) { if (i >= 0) sh.deleteRow(i + 2); return img; }
  const row = [[String(img.tipo), String(img.nome), String(img.url)]];
  if (i >= 0) sh.getRange(i + 2, 1, 1, 3).setValues(row); else sh.appendRow(row[0]);
  return img;
}

function deleteRow_(name, cols, key, value) {
  const sh = sheet_(name, cols);
  const row = findRow_(sh, cols.indexOf(key), value);
  if (row > 0) sh.deleteRow(row);
  return { deleted: row > 0 };
}

function lend_(loan) {
  if (!loan || !loan.isbn || !loan.pessoa) throw new Error('Livro e pessoa são obrigatórios');
  const sh = sheet_(ABA_EMPRESTIMOS, COLS_EMPRESTIMOS);
  loan.id = Utilities.getUuid().slice(0, 8);
  sh.appendRow(COLS_EMPRESTIMOS.map(c => loan[c] == null ? '' : String(loan[c])));
  return loan;
}

function returnLoan_(id, date) {
  const sh = sheet_(ABA_EMPRESTIMOS, COLS_EMPRESTIMOS);
  const row = findRow_(sh, 0, id);
  if (row < 0) throw new Error('Empréstimo não encontrado');
  sh.getRange(row, COLS_EMPRESTIMOS.indexOf('data_devolucao') + 1).setValue(date);
  return { id: id, data_devolucao: date };
}

function uploadCover_(isbn, dataUrl) {
  const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Imagem inválida');
  const it = DriveApp.getFoldersByName(PASTA_CAPAS);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(PASTA_CAPAS);
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], isbn + '.jpg');
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { url: 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w600' };
}

/* ---------- Busca de dados do livro (no servidor, sem bloqueio de CORS) ---------- */
function lookup_(isbn) {
  if (!/^\d{13}$/.test(isbn)) throw new Error('ISBN inválido');
  const reqs = LIVRARIAS.map(l => ({
    url: l.url + '/api/catalog_system/pub/products/search?fq=alternateIds_Ean:' + isbn,
    muteHttpExceptions: true, headers: { Accept: 'application/json' }
  }));
  reqs.push({ url: 'https://brasilapi.com.br/api/isbn/v1/' + isbn, muteHttpExceptions: true });
  reqs.push({ url: 'https://www.googleapis.com/books/v1/volumes?q=isbn:' + isbn +
    (GOOGLE_BOOKS_KEY ? '&key=' + GOOGLE_BOOKS_KEY : ''), muteHttpExceptions: true });
  let res = [];
  try { res = UrlFetchApp.fetchAll(reqs); }
  catch (e) { return { fontes: [], erro: String(e.message || e) }; }
  const nomes = LIVRARIAS.map(l => l.nome).concat(['BrasilAPI', 'Google Books']);
  const diag = res.map((r, i) => nomes[i] + ' ' + r.getResponseCode());
  const out = [];
  LIVRARIAS.forEach((l, i) => { const r = parseVtex_(res[i], isbn); if (r) { r.fonte = l.nome; out.push(r); } });
  const b = safeJson_(res[LIVRARIAS.length]);
  if (b && b.title) out.push({ fonte: 'BrasilAPI/' + (b.provider || ''), titulo: b.title, subtitulo: b.subtitle,
    autores: (b.authors || []).join('; '), editora: b.publisher, ano: b.year, paginas: b.page_count,
    assuntos: (b.subjects || []).join('; '), sinopse: b.synopsis, capa: b.cover_url });
  const g = safeJson_(res[LIVRARIAS.length + 1]);
  const v = g && g.items && g.items[0] && g.items[0].volumeInfo;
  if (v) out.push({ fonte: 'Google Books', titulo: v.title, subtitulo: v.subtitle, autores: (v.authors || []).join('; '),
    editora: v.publisher, ano: (v.publishedDate || '').slice(0, 4), paginas: v.pageCount,
    assuntos: (v.categories || []).join('; '), sinopse: v.description,
    capa: v.imageLinks && (v.imageLinks.thumbnail || '').replace('http://', 'https://') });
  return { fontes: out, diag: diag };
}

// Rode esta função no editor (botão ▶ Executar) para autorizar o acesso a sites externos e ver o resultado.
function testarBusca() {
  Logger.log(JSON.stringify(lookup_('9788525056009'), null, 2));
}

function safeJson_(r) {
  try { return r && r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null; } catch (e) { return null; }
}

function parseVtex_(r, isbn) {
  const arr = safeJson_(r);
  const p = Array.isArray(arr) && arr[0];
  if (!p) return null;
  const spec = name => {
    const key = Object.keys(p).find(k => k.toLowerCase() === name.toLowerCase());
    const val = key && p[key];
    return Array.isArray(val) ? val.join('; ') : (typeof val === 'string' ? val : '');
  };
  const first = (...names) => { for (const n of names) { const v = spec(n); if (v) return v; } return ''; };
  const img = p.items && p.items[0] && p.items[0].images && p.items[0].images[0];
  const anoTxt = first('Ano da Edição', 'Ano de Edição', 'Ano', 'Ano de Publicação', 'Número da edição', 'Edição');
  const ano = (anoTxt.match(/(19|20)\d{2}/) || [''])[0];
  return {
    titulo: nice_(first('Titulo', 'Título') || p.productName),
    subtitulo: nice_(first('Subtítulo', 'Subtitulo')),
    autores: autor_(first('Autor', 'Autores', 'Autor(es)')),
    editora: nice_(first('Editora', 'Selo') || p.brand),
    ano: ano,
    paginas: (first('Número de Páginas', 'Páginas', 'Numero de Paginas').match(/\d+/) || [''])[0],
    assuntos: (p.categories || []).map(c => c.split('/').filter(Boolean).pop()).filter(Boolean).slice(0, 4).join('; '),
    sinopse: limpa_(first('Sinopse') || p.description || p.metaTagDescription),
    capa: img ? img.imageUrl.replace('http://', 'https://') : ''
  };
}

// "ADMIRÁVEL MUNDO NOVO" -> "Admirável Mundo Novo" (só quando está tudo em maiúsculas)
function nice_(s) {
  s = String(s || '').trim();
  if (!s || s !== s.toUpperCase()) return s;
  const minus = ['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os', 'em', 'no', 'na', 'para', 'por', 'com'];
  return s.toLowerCase().split(' ').map((w, i) => (i > 0 && minus.indexOf(w) >= 0) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
// "HUXLEY, ALDOUS LEONARD" -> "Aldous Leonard Huxley"
function autor_(s) {
  return String(s || '').split(/;|\//).map(a => {
    a = nice_(a.trim());
    const m = a.match(/^([^,]+),\s*(.+)$/);
    return m ? m[2] + ' ' + m[1] : a;
  }).filter(Boolean).join('; ');
}
function limpa_(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 3000);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
