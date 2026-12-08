# Meus Livros: catálogo de livros no celular

App web (PWA) para catalogar livros por código de barras (câmera ou foto) ou ISBN digitado.
Os dados vão para uma planilha Google, com capas no Google Drive e controle de empréstimos.

**Fontes de dados**, em ordem:
1. [BrasilAPI ISBN](https://brasilapi.com.br/docs#tag/ISBN), que consulta a CBL, o Mercado Editorial, o Open Library e o Google Books
2. Google Books (direto), para completar capa e sinopse
3. Open Library (direto), incluindo as capas de covers.openlibrary.org

Se nenhuma fonte tiver a capa, dá para fotografá-la pelo app. A foto vai para a pasta
"Capas do catálogo de livros" no seu Drive.

## 1. Preparar a planilha (uma vez só)

1. Crie uma planilha nova em https://sheets.new (as abas Livros e Empréstimos são criadas pelo script no primeiro uso).
2. Abra **Extensões > Apps Script**.
3. Apague o conteúdo e cole o arquivo `apps-script/Code.gs`.
4. Na linha `const TOKEN = '...'`, troque o valor por uma senha longa só sua.
5. Clique em **Implantar > Nova implantação**, escolha o tipo **App da Web** e defina:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
6. Autorize o acesso quando o Google pedir. Na tela "O Google não verificou este app",
   clique em Avançado > Acessar. É o seu próprio script.
7. Copie a **URL do App da Web**, que termina em `/exec`.

Se você apagar uma das abas, o script cria de novo no próximo uso.

> Se você alterar o script depois, use **Implantar > Gerenciar implantações > Editar > Nova versão**
> para manter a mesma URL.

## 2. Usar o app

Na tela inicial ficam os livros que você está lendo e os que já leu, os autores (com foto da Wikipedia ou do Open Library) e os gêneros. Para marcar um livro como "Estou lendo", abra o livro e toque no botão. Para guardar na sua lista de leitura, toque em "Quero ler". Isso fica gravado na coluna leituras como `Nome (lendo AAAA-MM-DD)` ou `Nome (quero ler AAAA-MM-DD)`.

Na página **Autores** (toque em "Autores" no Início ou no menu ☰) cada autor tem um card com foto, nome,
quantidade de livros, uma biografia curta resumida da Wikipedia e os gêneros. Toque no card para editar.
O que você editar fica na aba Imagens da planilha (tipos `autor-bio` e `autor-generos`).

1. Abra https://ktraca.github.io/livros/ no celular.
2. Abra o menu ☰ › Configurações e cole a URL do App da Web e a chave (TOKEN).
3. Para instalar, use "Adicionar à tela inicial" no menu do navegador.

## Entrar com email e senha (v63)

Além da chave, o Alfredo e a Marina podem entrar com email e senha:
1. Atualize o script da planilha com o `apps-script/Code.gs` novo (Implantar > Gerenciar implantações > Editar > Nova versão).
   Mantenha as suas chaves em `TOKEN` e `USUARIOS` como estão.
2. No app, já entrando com a **chave pessoal**, abra ⚙️ Configurações › **Criar senha para entrar com email**,
   informe o seu email e uma senha (mínimo 8 caracteres). Cada pessoa cria a sua.
3. Em outro aparelho, abra ⚙️ e entre com email e senha.

Só quem tem uma chave pessoal (lista `USUARIOS` do script) consegue criar senha, e cada pessoa tem um email só.
As senhas não ficam no código nem na planilha: o script guarda apenas um "hash" (embaralhado, sem volta)
nas Propriedades do script. Depois de 5 senhas erradas seguidas, o email fica bloqueado por 15 minutos.
Trocar a senha desconecta os outros aparelhos. "Sair deste aparelho" encerra só aquele.

## Livros antigos, sem ISBN

Na tela Adicionar, abra "Livro antigo, sem ISBN?" e busque pelo título, autor, editora e/ou CDD.
O CDD (Classificação Decimal de Dewey, ex.: 869.3) indica o **assunto** do livro, não um livro específico,
por isso ele filtra a busca (no Open Library) em vez de achar o livro sozinho. Ao tocar numa obra, o app
mostra as edições, com as antigas (sem ISBN) primeiro. O livro é salvo com um código interno
(`SEM-ISBN-...`) no lugar do ISBN, e o CDD vai para a coluna `cdd`. Se digitar um CDD no campo do ISBN,
o app abre essa busca sozinho.

> A coluna `cdd` é nova (v46): atualize o script da planilha (Implantar > Gerenciar implantações > Editar > Nova versão).
> Enquanto não atualizar, o CDD é guardado nas Notas.

## Box (caixa com vários livros)

No cadastro, marque **Box** (logo abaixo de "Faz parte de uma obra em volumes"):
1. Primeiro escaneie o ISBN da caixa e escolha **O próprio box**. Coloque o nome, a foto e a quantidade de livros.
2. Ao salvar, o app fica pronto para cadastrar os livros do box: cada livro escaneado já entra nele
   (o aviso no topo mostra quantos faltam). Também dá para abrir o box e tocar em "Adicionar livro ao box".
3. Se a coleção também for em volumes, marque as duas opções em cada livro: volumes e Box.

No catálogo o box aparece como um card só, com as capas dos livros dentro. Buscando por texto, os livros aparecem um a um.
Na planilha, a coluna `box` do próprio box tem o ISBN dele mesmo (e `volumes` guarda a quantidade);
nos livros do box, `box` tem o ISBN do box.

> A coluna `box` é nova (v47): no script da planilha, acrescente `, 'box'` no fim da lista `COLS_LIVROS`
> e publique (Implantar > Gerenciar implantações > Editar > Nova versão).

## Livros pegos emprestados

Para um livro que o Alfredo ou a Marina pegou emprestado de outra pessoa, toque em **Cadastrar livro pego emprestado**
(Início › Emprestados) ou marque **Pegamos emprestado** no cadastro. Informe o dono (de quem pegamos) e quem pegou.
Esses livros não entram no catálogo, nas contagens, nos autores nem nas editoras: aparecem só em Emprestados,
na parte "Pegamos emprestado". Quando devolver, toque em **Devolvi ao dono** (com "Mostrar devolvidos" eles continuam visíveis).

Na planilha ficam na aba Livros: `dono` é o dono do livro e `pego_por` diz quem pegou
(`Marina`, ou `Marina; devolvido AAAA-MM-DD` depois da devolução).

> A coluna `pego_por` é nova (v54): no script da planilha, acrescente `, 'pego_por'` no fim da lista `COLS_LIVROS`
> e publique (Implantar > Gerenciar implantações > Editar > Nova versão).

## Colunas da planilha

**Livros:** isbn, titulo, subtitulo, autores, editora, ano, paginas, assuntos, sinopse, capa,
fonte, localizacao, notas, cadastrado_em, dono, genero, leituras, obra, volume, volumes, exemplares, cdd, box, pego_por

**Empréstimos:** id, isbn, titulo, pessoa, contato, data_emprestimo, devolver_ate, data_devolucao, notas
