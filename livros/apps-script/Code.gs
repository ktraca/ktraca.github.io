/**
 * Backend do Catálogo de Livros.
 * Cole este arquivo em Extensões > Apps Script da sua planilha,
 * defina TOKEN abaixo e publique como "App da Web"
 * (Executar como: Eu; Quem pode acessar: Qualquer pessoa).
 */

const TOKEN = 'TROQUE-POR-UMA-SENHA-LONGA';
const PASTA_CAPAS = 'Capas do catálogo de livros';

const ABA_LIVROS = 'Livros';
const ABA_EMPRESTIMOS = 'Empréstimos';
const COLS_LIVROS = ['isbn', 'titulo', 'subtitulo', 'autores', 'editora', 'ano', 'paginas',
  'assuntos', 'sinopse', 'capa', 'fonte', 'localizacao', 'notas', 'cadastrado_em'];
const COLS_EMPRESTIMOS = ['id', 'isbn', 'titulo', 'pessoa', 'contato', 'data_emprestimo',
  'devolver_ate', 'data_devolucao', 'notas'];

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
    if (req.token !== TOKEN) throw new Error('Chave inválida');
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      return json_({ ok: true, data: route_(req) });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function route_(req) {
  switch (req.action) {
    case 'list':
      return { livros: readAll_(ABA_LIVROS, COLS_LIVROS),
               emprestimos: readAll_(ABA_EMPRESTIMOS, COLS_EMPRESTIMOS) };
    case 'saveBook': return saveBook_(req.book);
    case 'deleteBook': return deleteRow_(ABA_LIVROS, COLS_LIVROS, 'isbn', req.isbn);
    case 'lend': return lend_(req.loan);
    case 'returnLoan': return returnLoan_(req.id, req.date);
    case 'uploadCover': return uploadCover_(req.isbn, req.dataUrl);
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

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
