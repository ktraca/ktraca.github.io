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

## Colunas da planilha

**Livros:** isbn, titulo, subtitulo, autores, editora, ano, paginas, assuntos, sinopse, capa,
fonte, localizacao, notas, cadastrado_em

**Empréstimos:** id, isbn, titulo, pessoa, contato, data_emprestimo, devolver_ate, data_devolucao, notas
