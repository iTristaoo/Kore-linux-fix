// Kore Electron shim — NixOS/Linux.
//
// Em vez de modificar o app.asar do OpenCode Desktop (read-only no nix store,
// e o loader embute um token por máquina), este shim:
//   1. aponta process.resourcesPath/app path para o app real (sem cópias);
//   2. carrega o main do app real via require() do .asar (Electron trata
//      .asar como diretório virtual — docs electronjs.org, "ASAR Archives");
//   3. injeta o loader do Kore em todo renderer oc://(renderer)/file:// em
//      dom-ready, com retry e diagnóstico; lendo o token do daemon DO DISCO
//      a cada boot (sempre atual);
//   4. registra tudo em KORE_SHIM_LOG para diagnóstico.
//
// Lançado pelo launcher (flake composto: wrapper do runtime com resources/app
// via argv; fora do flake: wrapper oficial com o shim no argv):
//   <electron|runtime> <app-path> [args do app]
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');
const { pathToFileURL } = require('url');

const REAL_APP = process.env.KORE_REAL_APP || '';
const REAL_RESOURCES = process.env.KORE_REAL_RESOURCES || path.dirname(REAL_APP);
const HOME = process.env.HOME || '';
const KORE_DIR = process.env.KORE_DIR || path.join(HOME, '.local/share/Kore');
const TOKEN_FILE =
  process.env.KORE_TOKEN_FILE || path.join(KORE_DIR, 'run/daemon.token');
const LOG_FILE =
  process.env.KORE_SHIM_LOG || path.join(KORE_DIR, 'logs/shim.log');
const DAEMON_BASE = process.env.KORE_DAEMON_BASE || 'http://127.0.0.1:41990';

// Async I/O keeps the main-process UI thread free (Electron performance guide,
// "Blocking the main process"). One mkdir promise is shared by all writes.
let logReady = null;
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  if (!logReady) logReady = fs.promises.mkdir(path.dirname(LOG_FILE), { recursive: true });
  logReady.then(() => fs.promises.appendFile(LOG_FILE, line)).catch(() => {});
}

// Mesma fonte usada pelo kore_asar.loader_js: src/kore_loader.js (copiado para
// o shim no build do flake). Mantém Python e Electron em sincronia.
const LOADER_TEMPLATE = path.join(__dirname, 'loader.js');
let cachedTemplate = null;
let cachedToken = null;

function loaderJs() {
  if (cachedToken === null) {
    try {
      cachedToken = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    } catch (_) {
      /* sem token: kore.js vai falhar 403 e o retry do loader tenta de novo */
      cachedToken = '';
    }
  }
  if (cachedTemplate === null) {
    try {
      cachedTemplate = fs.readFileSync(LOADER_TEMPLATE, 'utf8');
    } catch (_) {
      log(`loader template ausente: ${LOADER_TEMPLATE}`);
      return '';
    }
  }
  return cachedTemplate
    .replace('__KORE_BASE__', JSON.stringify(DAEMON_BASE))
    .replace('__KORE_TOKEN__', JSON.stringify(cachedToken));
}

function resolveMainPath() {
  try {
    const pkgRaw = fs.readFileSync(path.join(REAL_APP, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw);
    const main = pkg && pkg.main ? String(pkg.main) : 'index.js';
    return path.join(REAL_APP, main);
  } catch (_) {
    return '';
  }
}

function inject(wc) {
  return new Promise((resolve) => {
    let url = '';
    try {
      url = wc.getURL() || '';
    } catch (_) {
      resolve(false);
      return;
    }
    // A UI do OpenCode Desktop é servida pelo protocolo próprio (oc://renderer/...)
    // ou, em dev, file://; não injetar em páginas web externas.
    if (!/^(oc:|file:)/i.test(url)) {
      resolve(false);
      return;
    }
    const js = loaderJs();
    if (!js) {
      resolve(false);
      return;
    }
    Promise.resolve(wc.executeJavaScript(js, true)).then(
      () => {
        log(`loader injetado em ${url}`);
        resolve(true);
      },
      (err) => {
        log(`falha ao injetar em ${url}: ${err && err.stack ? err.stack : err}`);
        resolve(false);
      }
    );
  });
}

const injectedWcs = new WeakSet();
const attempts = new WeakMap();

function maybeInject(wc) {
  if (injectedWcs.has(wc)) return;
  let n = attempts.get(wc) || 0;
  if (n >= 24) {
    try {
      log(`injecao desistiu apos ${n} tentativas: ${wc.getURL ? wc.getURL() : '?'}`);
    } catch (_) {}
    return;
  }
  inject(wc).then(
    (ok) => {
      if (ok) {
        injectedWcs.add(wc);
        attempts.delete(wc);
      } else {
        attempts.set(wc, n + 1);
        setTimeout(() => maybeInject(wc), 1500);
      }
    },
    () => {
      attempts.set(wc, n + 1);
      setTimeout(() => maybeInject(wc), 1500);
    }
  );
}

if (!REAL_APP || !fs.existsSync(REAL_APP)) {
  log(`KORE_REAL_APP inválido: '${REAL_APP}'`);
  app.whenReady().then(() => app.quit());
} else {
  // O app real distingue dev de instalado por app.isPackaged/process.defaultApp.
  // Carregado via default_app (nosso shim), o Electron reportaria "não packaged"
  // e o app procuraria recursos em caminhos de desenvolvimento (ex.: resolveria
  // o opencode-cli em developmentResourcesRoot em vez do resources do pacote).
  try {
    Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
  } catch (_) {}
  try {
    delete process.defaultApp;
  } catch (_) {}
  // O app real espera resolver recursos (app.asar.unpacked, binários ao lado)
  // pelo resourcesPath do pacote original — aponte para ele antes de carregar.
  try {
    process.resourcesPath = REAL_RESOURCES;
  } catch (_) {}
  try {
    if (typeof app.setAppPath === 'function') app.setAppPath(REAL_APP);
  } catch (_) {}
  // Reproduz o default_app do Electron: remove o caminho do app (o shim) do argv,
  // deixando para o app real apenas os argumentos do usuário.
  try {
    if (process.argv.length > 1) process.argv.splice(1, 1);
  } catch (_) {}

  log(`shim boot: REAL_APP=${REAL_APP} argv=${JSON.stringify(process.argv)}`);

  function start() {
    try {
      require(REAL_APP);
      log(`shim ativo; app real: ${REAL_APP}`);
      try {
        const v = app.getVersion ? app.getVersion() : null;
        log(`shim ativo; app version: ${v}`);
      } catch (_) {}
    } catch (err) {
      const code = err && err.code;
      const mainPath = resolveMainPath();
      const target = mainPath || REAL_APP;
      const fail = (e) => {
        log(`falha ao carregar app real: ${e && e.stack ? e.stack : e}`);
        app.quit();
      };
      if (code === 'ERR_REQUIRE_ESM' || code === 'ERR_REQUIRE_ASYNC_MODULE') {
        // App 2.x é ESM: repassa via import() do arquivo resolvido (file URL).
        import(pathToFileURL(target).href)
          .then(() => log(`shim ativo (ESM); app real: ${REAL_APP}`))
          .catch(fail);
      } else {
        fail(err);
      }
    }
  }

  start();

  // Marca: o app real intitula as janelas "OpenCode"; mostrar "Kore".
  try {
    app.setName('Kore');
  } catch (_) {}
  const brandTitle = (title) => {
    const t = String(title || '').trim();
    return !t ? 'Kore' : t.replace(/OpenCode/g, 'Kore');
  };

  app.on('web-contents-created', (_event, wc) => {
    wc.on('page-title-updated', (event, title) => {
      try {
        const win = BrowserWindow.fromWebContents(wc);
        if (!win || win.isDestroyed()) return;
        event.preventDefault();
        win.setTitle(brandTitle(title));
      } catch (_) {}
    });
    // A document navigation (F5, DevTools reload, location.reload) reuses the
    // same WebContents and starts a new JS context. The "already injected"
    // marker must be cleared or the new page would load without the loader.
    // Electron <45 emits (event, url, isInPlace, isMainFrame); >=45 emits one
    // details object with isSameDocument/isMainFrame.
    wc.on('did-start-navigation', (details, url, isInPlace, isMainFrame) => {
      const d = details && typeof details === 'object' ? details : null;
      const isMain = d ? d.isMainFrame !== false : isMainFrame !== false;
      const sameDocument = d ? !!d.isSameDocument : !!isInPlace;
      if (!isMain || sameDocument) return;
      injectedWcs.delete(wc);
      attempts.delete(wc);
      log(`loader reinjetável após navegação: ${(d && d.url) || url || ''}`);
    });
    wc.on('dom-ready', () => maybeInject(wc));
    // fallback idempotente: retry de injeção até o renderer estar pronto
    wc.on('did-finish-load', () => maybeInject(wc));
  });
}
