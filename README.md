# LIFE — player de música com vitrola

Player de música em formato de **vitrola antiga**: o disco gira no ritmo do som, as cores e o fundo seguem a capa
da música, a letra sobe na tela sincronizada e tudo funciona **offline**. Roda como site, como app instalável (PWA)
e como APK Android (Capacitor), com a **mesma base de código**.

> Status: protótipo funcional. A integração com o Google Drive está pronta, mas **ainda não foi aprovada pelo Google**
> para uso público (veja "Google Cloud e o Client ID" e "Pontos negativos").
> Projeto desenvolvido com o apoio de IA (Claude, da Anthropic).

---

## Sumário
1. [O que o app faz](#1-o-que-o-app-faz)
2. [Tecnologias](#2-tecnologias)
3. [Como o projeto foi criado, passo a passo](#3-como-o-projeto-foi-criado-passo-a-passo)
4. [Arquitetura e decisões](#4-arquitetura-e-decisões)
5. [Como rodar, publicar e gerar o APK](#5-como-rodar-publicar-e-gerar-o-apk)
6. [Google Cloud e o Client ID](#6-google-cloud-e-o-client-id)
7. [Segurança e privacidade](#7-segurança-e-privacidade)
8. [Como foi testado (e o que NÃO foi)](#8-como-foi-testado-e-o-que-não-foi)
9. [Pontos negativos](#9-pontos-negativos)
10. [Pontos de melhoria (roadmap)](#10-pontos-de-melhoria-roadmap)
11. [Por que pode ser bom no futuro](#11-por-que-pode-ser-bom-no-futuro)
12. [Subir no GitHub](#12-subir-no-github)
13. [Direitos autorais](#13-direitos-autorais)

---

## 1. O que o app faz
- **Vitrola animada:** o disco gira de acordo com a música (graves e médios aceleram o giro). Ao tocar na vitrola abre o disco em destaque, com o nome da música no rótulo.
- **Cores da capa:** a capa é lida de dentro do arquivo; as cores de textos, botões, barras, a própria vitrola e o fundo (capa desfocada, efeito vidro) seguem a capa.
- **Identificação automática:** título e artista vêm das etiquetas do arquivo (ou do nome do arquivo). A letra é buscada sozinha.
- **Letra sincronizada:** sobe de baixo para cima no tempo da música.
- **Biblioteca permanente:** músicas enviadas ficam guardadas no aparelho (IndexedDB) e tocam sem internet. Para apagar, toque na música e depois na lixeira (confirmação em dois toques).
- **Google Drive:** conectar a conta, pesquisar, ouvir online, baixar para ouvir offline, atualizar a lista e desconectar.
- **Abertura:** disco com o logo aparece, gira 3 voltas e sai para a direita (toque para pular).
- **PWA:** instalável, abre sem internet. **APK:** mesma base, empacotada com Capacitor.
- **Layout sem rolagem** em computador/notebook e responsivo para celular e tablet.

## 2. Tecnologias
| Área | O que foi usado |
|---|---|
| Linguagens | TypeScript, HTML, CSS (sem framework) |
| Áudio | HTMLAudioElement + Web Audio API (`AnalyserNode`) |
| Desenho do disco | Canvas 2D |
| Armazenamento | IndexedDB (músicas em `Blob` + configurações) |
| Offline / PWA | Service Worker + Web App Manifest |
| Android | Capacitor 7 (`@capacitor/core`, `app`, `browser`, `android`) |
| Login Google | Google Identity Services (web) e OAuth 2.0 com PKCE (Android) |
| Build | esbuild (empacota o TypeScript em um único `dist/main.js`) |
| Letras | LRCLIB (serviço gratuito) e letras gravadas no arquivo (ID3 `USLT`/`SYLT`) |

## 3. Como o projeto foi criado, passo a passo
1. **Ponto de partida:** uma foto de vitrola como referência visual. A foto foi recortada (sem as bordas vazias) e o **braço** foi separado em outra camada.
2. **Disco girando:** em vez de animar a foto, um `<canvas>` desenha um disco de vinil por cima da foto. Para casar com a perspectiva, o círculo é achatado numa **elipse** (`scale(1, ry/rx)`). A camada do braço vem por cima do disco, então o disco passa "por baixo" da agulha. O disco tem reflexos e uma marca colorida que giram junto, deixando o movimento visível.
3. **Girar "de acordo com a música":** a Web Audio API lê o espectro do som (`AnalyserNode`). A energia dos graves/médios, suavizada (sobe rápido, desce devagar), soma-se a uma velocidade-base. Pausou, o disco desacelera até parar.
4. **Disco em destaque:** uma janela com o mesmo desenho em tamanho grande, com o nome da música no rótulo, sincronizado com o disco da vitrola (mesmo ângulo).
5. **Leitura da capa e das etiquetas:** foram escritos leitores binários próprios (sem biblioteca) para **MP3 (ID3 v2.2/2.3/2.4), FLAC e M4A/MP4**. Eles extraem capa, título, artista e letra. São leituras só do cabeçalho do arquivo, então são rápidas.
6. **Tema pela capa:** a capa é reduzida a 48×48 pixels; as cores são agrupadas por matiz, pesando as mais vivas, para achar cor principal e secundária. Daí saem as variáveis CSS (cores, vidro, fundo). A vitrola muda de cor com `hue-rotate`/`saturate`. Capas em preto e branco geram um tema neutro. O texto sempre mantém contraste (fundo escuro + cores claras).
7. **Letras:** ordem de busca: letra com tempo gravada no arquivo → LRCLIB (escolhendo a versão com duração parecida) → letra simples do arquivo. O texto é limpo ("(Official Video)", "[HD]") antes da busca, com uma segunda tentativa mais geral. A linha atual é achada por busca binária a cada quadro de animação.
8. **Tela sem rolagem:** a altura da tela é a referência (`--ph`, com `dvh`); a vitrola e o painel se dimensionam para caberem juntos. No celular o layout vira uma coluna.
9. **Segurança:** política de segurança do navegador (CSP), nenhum `innerHTML`/`eval`, limites de tamanho e validação de respostas externas.
10. **Biblioteca permanente + lixeira:** cada música é guardada como `Blob` no IndexedDB. Ao abrir o app, a lista volta, com a última música e o volume.
11. **Google Drive:** login OAuth 2.0 com escopo de leitura, listagem/pesquisa pela API do Drive, download com barra de progresso e verificação de tamanho, e opção de ouvir sem guardar.
12. **PWA:** `manifest.webmanifest`, ícones gerados do logo, Service Worker que guarda o app (estratégia "cache primeiro, atualiza em segundo plano"; versão do cache muda a cada build).
13. **Android:** Capacitor empacota a mesma pasta `www/`. O login do Google no Android usa o navegador do sistema (PKCE) e volta ao app por um link (`com.life.player:/oauth2redirect`).
14. **Abertura animada:** só CSS (`@keyframes`): aparece, 3 voltas (1080°), sai rolando para a direita enquanto o app é revelado.

## 4. Arquitetura e decisões
```
index.html  style.css  config.js  manifest.webmanifest  sw.js   ← app web / PWA
src/
  main.ts        player, playlist, tema, letras, lixeira, integra os módulos
  db.ts          IndexedDB (músicas e configurações)
  drive.ts       tela e API do Google Drive
  drive-auth.ts  login Google (web: GIS · Android: PKCE) e revogação
  intro.ts       controle da abertura
  pwa.ts         registro do Service Worker
  dom.ts         utilitário para buscar elementos
scripts/         build.mjs (esbuild + www/) · serve.mjs (teste local) · android-setup.mjs
assets/ icons/   imagens (vitrola, braço, logo, ícones do PWA)
android/         projeto Android (Capacitor)
```
Decisões e motivos:
- **Sem framework:** o app é pequeno e precisa ser leve; menos dependências = menos superfície de ataque.
- **Um único `dist/main.js` (IIFE):** funciona abrindo o `index.html` direto, no PWA e no Capacitor.
- **Músicas como `Blob` no IndexedDB:** é o que permite tocar offline de verdade, sem links temporários.
- **Token do Google só na memória:** nunca em `localStorage`; some ao fechar o app.
- **Sem servidor próprio:** nenhum dado do usuário passa por mim; custo de hospedagem ≈ zero.
- **Escopo `drive.readonly`:** o menor que permite listar, pesquisar e baixar dentro do app (nunca altera nem apaga).

## 5. Como rodar, publicar e gerar o APK
```bash
npm install
npm run typecheck      # confere o TypeScript
npm run build          # gera dist/main.js e a pasta www/
npm run serve          # http://localhost:8080 (PWA funciona em localhost)
```
**Publicar a versão web:** suba a pasta `www/` em qualquer hospedagem HTTPS estática.
```bash
npx netlify-cli deploy --dir=www --prod     # Netlify (ou arraste www em app.netlify.com/drop)
npx wrangler pages deploy www               # Cloudflare Pages
```
Depois de publicado: no celular, "Instalar app" (Chrome/Android) ou "Compartilhar → Adicionar à Tela de Início" (iPhone).

**Gerar o APK** (precisa de Node 20+, JDK 21 e Android SDK 35 / Android Studio):
```bash
npm run android:sync    # build + copia o site para o projeto Android
npm run android:apk     # android/app/build/outputs/apk/debug/app-debug.apk
npm run android:open    # alternativa: abre o Android Studio → Build → Build APK(s)
```
Para a Play Store gere um pacote **release assinado** no Android Studio (Build → Generate Signed Bundle / APK). Guarde a chave (`.jks`) fora do repositório.

## 6. Google Cloud e o Client ID
O app **não tem servidor**. Para cada pessoa conectar o *próprio* Drive, o Google precisa saber qual aplicativo está pedindo acesso. Isso é o **Client ID** (um identificador público, não é senha) criado no Google Cloud.

Configuração (uma vez):
1. [console.cloud.google.com](https://console.cloud.google.com) → crie um projeto.
2. **APIs e serviços → Biblioteca → Google Drive API → Ativar.**
3. **Tela de consentimento OAuth:** nome do app (LIFE), e-mail de suporte, logo. Em modo **Teste**, adicione os e-mails em "Usuários de teste".
4. **Credenciais → Criar credenciais → ID do cliente OAuth → Aplicativo da Web.** Em "Origens JavaScript autorizadas" coloque o endereço exato do site (`https://seu-site...`, sem barra no final) e `http://localhost:8080` para testes.
5. Copie o ID para `googleClientId` em **`config.js`**, rode `npm run build` e publique de novo.
6. **Para o APK:** crie outro ID, tipo **Android**, com pacote `com.life.player` e a impressão digital SHA-1 da sua chave (`keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android`). Em "Configurações avançadas", ative **esquema de URI personalizado**. Copie para `androidClientId`.

Por que o Google "controla" isso? Para o usuário ver quem está pedindo acesso, o que será acessado, e poder revogar a qualquer momento em myaccount.google.com/permissions.

## 7. Segurança e privacidade
- **CSP** no `index.html`: só roda código do próprio app; conexões somente para o próprio site, Google (login/Drive) e LRCLIB.
- **Sem `innerHTML`/`eval`/`document.write`:** nomes de arquivos, etiquetas, letras e respostas de APIs entram sempre como texto.
- **Limites:** tamanho de etiquetas, de letras, número de músicas (300) e de cada download (300 MB); respostas externas são validadas por tipo.
- **Token do Google:** só em memória, validade de ~1 hora, enviado em cabeçalho (nunca na URL); "Desconectar" revoga o acesso no Google.
- **Respeito às permissões:** arquivos com download bloqueado pelo dono não são baixados.
- **Android:** login pelo navegador do sistema (nunca dentro da WebView), PKCE com `state`, backup automático desligado.
- **Privacidade:** nada é enviado a um servidor próprio. Para a busca de letras, só artista e título vão ao lrclib.net, sem cookies.

## 8. Como foi testado (e o que NÃO foi)
**Testado** (navegador Chromium real, automatizado, mais testes unitários com simulações):
- PWA instalável (sem erros de instalabilidade), Service Worker guardando o app, **abrir e tocar música sem internet** após recarregar.
- Música guardada no IndexedDB, volume e última música restaurados, lixeira apagando da lista e do aparelho.
- Capa, tema de cores, fundo, letra sincronizada com um MP3 real; leitores ID3 v2.2/2.3/2.4, FLAC e M4A.
- Drive com **respostas simuladas do Google**: lista, pesquisa, download, "ouvir online", detecção de atualização, token expirado, desconexão e revogação; token não aparece em `localStorage`/cache.
- Lógica do login Android (PKCE, `state`, troca de código, revogação) com plugins simulados.
- Zero violações de CSP e zero erros no console; layouts de 1364×570 (notebook) e 390×844 (celular); animação de abertura quadro a quadro.

**NÃO testado:**
- Login real com uma conta Google (precisa de Client ID e de um site publicado).
- Busca real no LRCLIB (o ambiente de teste não tinha acesso).
- **Compilação do APK** e execução em aparelho Android real.
- iPhone/Safari, Firefox e aparelhos de baixo desempenho.

## 9. Pontos negativos
- **Drive ainda não aprovado para o público.** `drive.readonly` é um escopo *restrito*: em modo Teste só 100 usuários cadastrados; em Produção sem verificação aparece "app não verificado" e há limite de 100. Tirar isso exige verificação do Google (inclui avaliação de segurança), demorada e possivelmente paga.
- **"Ouvir online" baixa o arquivo inteiro** antes de tocar (o Drive não aceita o cabeçalho de login no `<audio>`), então músicas grandes demoram.
- **Token dura ~1 hora** e não é renovado em segundo plano (sem refresh token, de propósito). Depois disso é preciso reconectar.
- **Armazenamento do navegador não é infinito:** o navegador pode limitar ou, em alguns casos (principalmente iOS/Safari sem instalar o PWA), apagar dados. O app pede armazenamento persistente, mas não há garantia.
- **Backup/sincronização:** as músicas existem só no aparelho; trocar de aparelho exige baixar de novo.
- **Android em segundo plano:** o áudio pode ser pausado pelo sistema com o app fechado/tela apagada (falta um serviço em primeiro plano).
- **Identificação por nome/etiqueta:** arquivos sem etiquetas e com nomes ruins podem não achar a letra; músicas raras podem não existir no LRCLIB. Letra gravada sem tempo é apenas aproximada.
- **Dependência de terceiro** (LRCLIB) para letras.
- **Faltam recursos de player:** favoritos, playlists nomeadas, aleatório, repetir, fila e equalizador.
- **Imagem da vitrola em baixa resolução** (360 px): em telas grandes fica um pouco suave.
- **Sem testes automatizados no repositório:** os testes foram feitos à parte; não há CI.
- **Só pt-BR** e acessibilidade básica (foco, rótulos), sem auditoria completa.
- **Formatos:** o suporte depende do navegador (MP3/WAV/FLAC/OGG/AAC variam entre plataformas).

## 10. Pontos de melhoria (roadmap)
1. **Trocar para `drive.file` + Google Picker:** a pessoa escolhe os arquivos numa janela do Google, sem aviso de "não verificado" e sem limite de 100 usuários (escopo não sensível). Perde a lista dentro do app, ganha viabilidade pública.
2. **Política de privacidade e termos** (página simples) + domínio próprio verificado, exigidos para publicar a tela de consentimento.
3. **Áudio em segundo plano no Android** (plugin/serviço em primeiro plano) e controles na tela de bloqueio.
4. **Playlists, favoritos, aleatório, repetir, fila** e edição de título/artista/capa.
5. **Exportar/importar a biblioteca** e, se desejado, sincronização entre aparelhos (exige backend).
6. **Testes automatizados** (Playwright + Vitest) e **CI com GitHub Actions** (build, testes e deploy no GitHub Pages/Netlify).
7. **Arte em maior resolução ou vetorial** para a vitrola e variações de tema.
8. **Internacionalização** (en/es) e **auditoria de acessibilidade** (WCAG).
9. **Cache inteligente e limite de espaço:** mostrar espaço usado e permitir limpar por tamanho.
10. **Publicar na Play Store** (bundle `.aab` assinado) e, se houver interesse, versão iOS.

## 11. Por que pode ser bom no futuro
- **Modelo sem servidor:** o usuário usa a própria conta e os próprios arquivos; o custo de manter é praticamente zero e há pouco risco com dados de terceiros (bom para a LGPD).
- **Mesma base para web, PWA e Android:** cada melhoria vale para todas as plataformas.
- **O Google Cloud oferece o que seria difícil de fazer sozinho:** login seguro, controle de permissões pelo próprio usuário, API estável e cota gratuita.
- **Com poucos ajustes vira algo publicável:** trocar para `drive.file` + Picker, ter política de privacidade e domínio próprio tira a barreira da verificação e permite abrir para qualquer pessoa. Depois, backup/sincronização opcional, áudio em segundo plano e playlists aproximam o app de um player de verdade.
- **Diferencial visual:** a vitrola que reage ao som e às cores da capa é uma identidade forte para portfólio e para um produto de nicho (colecionadores, quem guarda músicas próprias, estúdios e bandas independentes).

## 12. Subir no GitHub
1. No github.com, crie um repositório **vazio** (sem README), por exemplo `life-player`.
2. Na pasta do projeto:
```bash
git init
git add .
git commit -m "LIFE: player de música com vitrola (PWA + Android)"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/life-player.git
git push -u origin main
```
(ou, com o GitHub CLI: `gh repo create life-player --public --source=. --push`)

Antes do `git add .`, rode `git status` e confira que **não** aparecem `node_modules/`, chaves (`.jks`, `.keystore`) nem senhas. O `.gitignore` já cobre isso. O `config.js` guarda só IDs públicos.

Atualizações futuras:
```bash
git add .
git commit -m "descreva a mudança"
git push
```

## 13. Direitos autorais
Use apenas músicas que você tem direito de ouvir e baixar. O app não contorna restrições: respeita a permissão de download definida no Drive e só lê arquivos que o próprio usuário autorizar. A arte da vitrola e do logo é de uso do autor do projeto; defina uma licença (ex.: MIT) antes de tornar o repositório público.
