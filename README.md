# LIFE — player de música com vitrola (Web, PWA e Android)

Mesma base de código para o site, o app instalável (PWA) e o APK (Capacitor).

## O que o app faz
- Disco da vitrola que gira no ritmo da música; cores e fundo seguem a capa; letra que sobe no tempo da música.
- Abertura com o disco do logo (3 voltas e sai para a direita; toque para pular).
- **Biblioteca permanente:** as músicas enviadas ficam guardadas no aparelho (IndexedDB) e tocam sem internet.
  Para apagar: toque na música e depois na lixeira (toque de novo em "Apagar?" para confirmar).
- **Google Drive** (ícone embaixo do logo): conectar, pesquisar, ouvir online, baixar para ouvir offline, atualizar e desconectar.
- Volume e última música ficam salvos no aparelho.

## Comandos
```bash
npm install            # 1ª vez
npm run typecheck      # confere o TypeScript
npm run build          # gera dist/main.js e a pasta www/ (site pronto)
npm run serve          # testa em http://localhost:8080 (PWA funciona em localhost)
```
Também dá para abrir `index.html` direto no navegador (sem modo offline/instalação, que exigem http/https).

## Publicar a versão web (URL pública)
Suba a pasta **`www/`** em qualquer hospedagem HTTPS estática. Exemplos:
```bash
npx netlify-cli deploy --dir=www --prod          # Netlify
npx wrangler pages deploy www                    # Cloudflare Pages
npx firebase-tools deploy --only hosting         # Firebase (public = "www")
```
Depois de publicado, abra a URL no celular: o navegador oferece **Instalar app** (Android/Chrome) ou use
**Compartilhar → Adicionar à Tela de Início** (iPhone/Safari). Depois da primeira abertura ele abre sem internet.

## Google Drive — configuração (uma vez)
O app só pede permissão de **leitura** (`drive.readonly`). O token fica só na memória: nunca é gravado.
1. Google Cloud Console → crie um projeto → **APIs e serviços → Biblioteca → Google Drive API → Ativar**.
2. **Tela de consentimento OAuth** → Externo → adicione seu e-mail em "Usuários de teste".
3. **Credenciais → Criar credenciais → ID do cliente OAuth → Aplicativo da Web**
   - Origens JavaScript autorizadas: `https://SEU-SITE` e `http://localhost:8080`.
   - Copie o ID para `googleClientId` em **config.js**.
4. Para o **APK**: crie outro ID do tipo **Android**
   - Nome do pacote: `com.life.player` + impressão digital SHA-1 da sua chave
     (`keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android`).
   - Em "Configurações avançadas", ative **Ativar esquema de URI personalizado**.
   - Copie o ID para `androidClientId` em **config.js**.
5. Rode `npm run build` e publique de novo.

Observação: `drive.readonly` é um escopo restrito do Google. Em modo "Teste" funciona para até 100 usuários de teste;
para abrir ao público o Google exige verificação do app.
Use apenas músicas que você tem direito de ouvir/baixar. Arquivos com download bloqueado pelo dono não são baixados.

## Gerar o APK (Android)
Requisitos na sua máquina: **Node 20+**, **JDK 21** e **Android SDK 35** (Android Studio).
A pasta `android/` já está pronta (ícone, abertura e link de retorno do login).
```bash
npm install
npm run android:sync     # build + copia o site para o app Android
npm run android:apk      # gera android/app/build/outputs/apk/debug/app-debug.apk
# ou: npm run android:open  (abre o Android Studio → Build → Build APK(s))
```
Para publicar na Play Store gere um APK/AAB **release** assinado pelo Android Studio (Build → Generate Signed Bundle / APK).

## Estrutura
```
index.html  style.css  config.js  manifest.webmanifest  sw.js   ← app web / PWA
src/        main.ts (player) db.ts (armazenamento) drive.ts drive-auth.ts intro.ts pwa.ts dom.ts
scripts/    build.mjs  serve.mjs  android-setup.mjs
assets/ icons/          ← imagens (vitrola, logo, ícones do PWA)
www/                    ← site pronto (gerado por npm run build)
android/                ← projeto Android (Capacitor)
```

## Segurança
- CSP no `index.html` (só roda código do próprio app; conexões só para Google, LRCLIB e o próprio site).
- Sem `innerHTML`/`eval`; nomes de arquivos, letras e respostas externas entram só como texto.
- Token do Google só em memória; "Desconectar" revoga o acesso no Google.
- Android: backup automático desligado; login pelo navegador do sistema (PKCE), nunca dentro da WebView.
- Letras: a busca na internet envia só artista e título para lrclib.net (sem cookies).
