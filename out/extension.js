"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deactivate = exports.activate = void 0;
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const child_process_1 = require("child_process");
const vscode = __importStar(require("vscode"));
const OUTPUT_NAME = "1C";
const CREDS_FILE = "onec-xml-sync.json";
const LOG_FILE = "onec-xml-sync.log";
const LEGACY_CREDS = ".onec-xml-sync.json";
const PROGRESS_CAP_WHILE_RUNNING = 90;
const TAIL_LINES = 40;
let output;
let status;
let running = false;
let viewProvider;
let progressPty;
let progressTerminal;
let debugChild;
let debugMinimizeTimer;
function activate(context) {
    output = vscode.window.createOutputChannel(OUTPUT_NAME);
    status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    setStatus("idle");
    status.show();
    viewProvider = new ConfigViewProvider(context.extensionUri);
    context.subscriptions.push(output, status, vscode.window.registerWebviewViewProvider("onecXmlSync.actions", viewProvider, {
        webviewOptions: { retainContextWhenHidden: false }
    }), vscode.commands.registerCommand("onec.dumpConfigToFiles", () => run("dump")), vscode.commands.registerCommand("onec.loadConfigFromFiles", () => run("load")), vscode.commands.registerCommand("onec.updateDBCfg", () => run("update")), vscode.commands.registerCommand("onec.publishMobileApp", () => run("publish")), vscode.commands.registerCommand("onec.startDebug", () => startDebug()), vscode.commands.registerCommand("onec.stopDebug", () => stopDebug()));
    const folder = workspaceFolder();
    if (folder) {
        migrateCreds(folder);
        ensureGitignore(folder);
    }
    viewProvider.refreshFromDisk();
}
exports.activate = activate;
function deactivate() {
    status?.dispose();
    output?.dispose();
}
exports.deactivate = deactivate;
class ConfigViewProvider {
    extensionUri;
    view;
    constructor(extensionUri) {
        this.extensionUri = extensionUri;
    }
    resolveWebviewView(webviewView) {
        this.view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this.html(webviewView.webview);
        webviewView.webview.onDidReceiveMessage((message) => {
            if (message.type === "save") {
                const folder = workspaceFolder();
                if (!folder) {
                    void vscode.window.showErrorMessage("Откройте папку проекта, чтобы сохранить параметры базы.");
                    return;
                }
                const creds = {
                    infobasePath: (message.infobasePath ?? "").trim(),
                    user: (message.user ?? "").trim(),
                    password: message.password ?? "",
                    platformVersion: (message.platformVersion ?? "").trim(),
                    includeExtensions: message.includeExtensions !== false
                };
                writeCreds(folder, creds);
                void vscode.window.showInformationMessage("Параметры базы сохранены.");
            }
            else if (message.type === "dump") {
                void run("dump");
            }
            else if (message.type === "load") {
                void run("load");
            }
            else if (message.type === "update") {
                void run("update");
            }
            else if (message.type === "includeExtensions") {
                const folder = workspaceFolder();
                if (!folder) {
                    return;
                }
                const creds = readCreds(folder);
                creds.includeExtensions = message.includeExtensions !== false;
                writeCreds(folder, creds);
            }
            else if (message.type === "refreshExtensions") {
                void refreshExtensionsFromInfobase(true);
            }
            else if (message.type === "dumpExtension") {
                void run("dumpExtension", (message.extensionName ?? "").trim());
            }
            else if (message.type === "loadExtension") {
                void run("loadExtension", (message.extensionName ?? "").trim());
            }
            else if (message.type === "updateExtension") {
                void run("updateExtension", (message.extensionName ?? "").trim());
            }
            else if (message.type === "publish") {
                void run("publish");
            }
            else if (message.type === "startDebug") {
                void startDebug();
            }
            else if (message.type === "stopDebug") {
                void stopDebug();
            }
            else if (message.type === "platform") {
                const folder = workspaceFolder();
                if (!folder) {
                    return;
                }
                const creds = readCreds(folder);
                creds.platformVersion = (message.platformVersion ?? "").trim();
                writeCreds(folder, creds);
            }
            else if (message.type === "thin") {
                void launchVisible("ENTERPRISE", (message.platformVersion ?? "").trim(), "thin");
            }
            else if (message.type === "thick") {
                void launchVisible("ENTERPRISE", (message.platformVersion ?? "").trim(), "thick");
            }
            else if (message.type === "designer") {
                void launchVisible("DESIGNER", (message.platformVersion ?? "").trim(), "designer");
            }
        });
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this.refreshFromDisk();
            }
        });
        this.refreshFromDisk();
        void refreshExtensionsFromInfobase(false);
    }
    refreshFromDisk() {
        const folder = workspaceFolder();
        const creds = folder ? readCreds(folder) : emptyCreds();
        const platforms = listPlatforms();
        let selected = creds.platformVersion;
        if (platforms.length > 0 && !platforms.some((item) => item.version === selected)) {
            selected = platforms[0].version;
            if (folder) {
                writeCreds(folder, { ...creds, platformVersion: selected });
            }
        }
        void this.view?.webview.postMessage({
            type: "fill",
            ...creds,
            platformVersion: selected,
            platforms
        });
    }
    setExtensions(names) {
        void this.view?.webview.postMessage({ type: "extensions", extensions: names });
    }
    html(webview) {
        const nonce = String(Date.now());
        const csp = webview.cspSource;
        const font = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "codicon.ttf"));
        const oneMark = `<svg class="onec-mark" viewBox="0 0 16 16" aria-hidden="true"><rect x="1" y="1" width="14" height="14" rx="3" fill="#F5C400"/><path fill="#1c1c1c" d="M7.2 4.2h1.7V12H7.2V6.1L5.6 7v-1.4l1.6-1.4z"/></svg>`;
        return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp} 'unsafe-inline'; font-src ${csp}; script-src 'nonce-${nonce}';">
<style>
  @font-face { font-family: "codicon"; src: url("${font}") format("truetype"); }
  .codicon { font-family: "codicon"; font-size: 16px; line-height: 16px; width: 16px; text-align: center; }
  .codicon-refresh:before { content: "\\eb37"; }
  .codicon-cloud-download:before { content: "\\eac2"; }
  .codicon-cloud-upload:before { content: "\\eac3"; }
  .codicon-database:before { content: "\\eace"; }
  .codicon-device-mobile:before { content: "\\eadb"; }
  .codicon-debug-start:before { content: "\\ead3"; }
  .codicon-debug-stop:before { content: "\\ead7"; }
  .onec-mark { width: 16px; height: 16px; flex: 0 0 16px; }
  #platformVersion, #extensionName { margin-bottom: 10px; }
  input[type="checkbox"] { width: auto; height: auto; display: inline-block; margin: 0 6px 0 0; }
  .check { display: flex; align-items: center; font-size: 13px; color: var(--vscode-foreground); }
  .block + .block { margin-top: 28px; }
  .block + .block > label:first-child,
  .block + .block > h2:first-child { margin-top: 0; }
  .block > .save:last-child { margin-bottom: 0; }
  h2 { margin: 0 12px 8px; font-size: 11px; font-weight: 600; color: var(--vscode-descriptionForeground, var(--vscode-foreground)); }
  body { font-family: var(--vscode-font-family); font-size: 13px; color: var(--vscode-foreground); background: var(--vscode-sideBar-background); margin: 0; padding: 8px 0 0; }
  label { display: block; margin: 6px 12px 2px; font-size: 11px; color: var(--vscode-descriptionForeground, var(--vscode-foreground)); }
  input, select {
    display: block; width: calc(100% - 24px); margin: 0 12px;
    box-sizing: border-box; height: 22px; padding: 0 6px;
    background: var(--vscode-input-background, #3c3c3c);
    color: var(--vscode-input-foreground, #cccccc);
    border: 1px solid var(--vscode-input-border, #3c3c3c);
    outline: none; font: inherit;
  }
  input:focus { border-color: var(--vscode-focusBorder, #007fd4); }
  .save {
    display: block; margin: 8px 12px 10px; padding: 0 8px; height: 22px;
    background: var(--vscode-input-background, #3c3c3c);
    color: var(--vscode-input-foreground, #cccccc);
    border: 1px solid var(--vscode-input-border, #3c3c3c);
    font: inherit; text-align: left; cursor: pointer;
  }
  #save { margin-bottom: 0; }
  .check { margin: 8px 12px; }
  .save:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
  .row {
    display: flex; align-items: center; gap: 6px; height: 22px;
    padding: 0 12px; cursor: pointer; color: var(--vscode-foreground); background: transparent;
  }
  .row:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
</style>
</head>
<body>
  <section class="block">
  <label for="infobase">Путь к базе</label>
  <input id="infobase" type="text">
  <label for="user">Пользователь</label>
  <input id="user" type="text">
  <label for="password">Пароль</label>
  <input id="password" type="password">
  <button id="save" class="save" type="button">Сохранить</button>
  <label class="check" for="includeExtensions"><input id="includeExtensions" type="checkbox"> Выгружать/Загружать расширение</label>
  <div class="row" id="dump"><span class="codicon codicon-cloud-download"></span><span>Выгрузить конфигурацию в файлы</span></div>
  <div class="row" id="load"><span class="codicon codicon-cloud-upload"></span><span>Загрузить конфигурацию из файлов</span></div>
  <div class="row" id="update"><span class="codicon codicon-database"></span><span>Обновить базу данных</span></div>
  </section>
  <section class="block">
  <h2>Расширение</h2>
  <label for="extensionName">Расширение</label>
  <select id="extensionName"></select>
  <div class="row" id="refreshExtensions"><span class="codicon codicon-refresh"></span><span>Обновить список расширений</span></div>
  <div class="row" id="dumpExtension"><span class="codicon codicon-cloud-download"></span><span>Выгрузить расширение в проект</span></div>
  <div class="row" id="loadExtension"><span class="codicon codicon-cloud-upload"></span><span>Загрузить расширение в базу</span></div>
  <div class="row" id="updateExtension"><span class="codicon codicon-database"></span><span>Обновить расширение в базе</span></div>
  </section>
  <section class="block">
  <label for="platformVersion">Версия платформы</label>
  <select id="platformVersion"></select>
  <div class="row" id="thin">${oneMark}<span>Запустить тонкий клиент</span></div>
  <div class="row" id="thick">${oneMark}<span>Запустить толстый клиент</span></div>
  <div class="row" id="designer">${oneMark}<span>Запустить конфигуратор</span></div>
  </section>
  <section class="block">
  <h2>Мобильное приложение</h2>
  <div class="row" id="publish"><span class="codicon codicon-device-mobile"></span><span>Опубликовать МП</span></div>
  <div class="row" id="startDebug"><span class="codicon codicon-debug-start"></span><span>Запуск отладки</span></div>
  <div class="row" id="stopDebug"><span class="codicon codicon-debug-stop"></span><span>Прекратить отладку</span></div>
  </section>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const infobase = document.getElementById("infobase");
    const user = document.getElementById("user");
    const password = document.getElementById("password");
    document.getElementById("save").addEventListener("click", () => {
      vscode.postMessage({
        type: "save",
        infobasePath: infobase.value,
        user: user.value,
        password: password.value,
        platformVersion: document.getElementById("platformVersion").value,
        includeExtensions: document.getElementById("includeExtensions").checked
      });
    });
    document.getElementById("includeExtensions").addEventListener("change", () => {
      vscode.postMessage({
        type: "includeExtensions",
        includeExtensions: document.getElementById("includeExtensions").checked
      });
    });
    const platformVersion = document.getElementById("platformVersion");
    platformVersion.addEventListener("change", () => {
      vscode.postMessage({ type: "platform", platformVersion: platformVersion.value });
    });
    document.getElementById("thin").addEventListener("click", () => {
      vscode.postMessage({ type: "thin", platformVersion: platformVersion.value });
    });
    document.getElementById("thick").addEventListener("click", () => {
      vscode.postMessage({ type: "thick", platformVersion: platformVersion.value });
    });
    document.getElementById("designer").addEventListener("click", () => {
      vscode.postMessage({ type: "designer", platformVersion: platformVersion.value });
    });
    document.getElementById("dump").addEventListener("click", () => vscode.postMessage({ type: "dump" }));
    document.getElementById("load").addEventListener("click", () => vscode.postMessage({ type: "load" }));
    document.getElementById("update").addEventListener("click", () => vscode.postMessage({ type: "update" }));
    document.getElementById("refreshExtensions").addEventListener("click", () => {
      vscode.postMessage({ type: "refreshExtensions" });
    });
    document.getElementById("dumpExtension").addEventListener("click", () => {
      vscode.postMessage({ type: "dumpExtension", extensionName: document.getElementById("extensionName").value });
    });
    document.getElementById("loadExtension").addEventListener("click", () => {
      vscode.postMessage({ type: "loadExtension", extensionName: document.getElementById("extensionName").value });
    });
    document.getElementById("updateExtension").addEventListener("click", () => {
      vscode.postMessage({ type: "updateExtension", extensionName: document.getElementById("extensionName").value });
    });
    document.getElementById("publish").addEventListener("click", () => vscode.postMessage({ type: "publish" }));
    document.getElementById("startDebug").addEventListener("click", () => vscode.postMessage({ type: "startDebug" }));
    document.getElementById("stopDebug").addEventListener("click", () => vscode.postMessage({ type: "stopDebug" }));
    window.addEventListener("message", (event) => {
      const data = event.data || {};
      if (data.type === "fill") {
        infobase.value = data.infobasePath || "";
        user.value = data.user || "";
        password.value = data.password || "";
        const platformVersion = document.getElementById("platformVersion");
        platformVersion.innerHTML = "";
        (data.platforms || []).forEach((item) => {
          const option = document.createElement("option");
          option.value = item.version;
          option.textContent = item.version;
          platformVersion.appendChild(option);
        });
        if (data.platformVersion) {
          platformVersion.value = data.platformVersion;
        }
        document.getElementById("includeExtensions").checked = data.includeExtensions !== false;
      }
      if (data.type === "extensions") {
        const extensionName = document.getElementById("extensionName");
        const previous = extensionName.value;
        extensionName.innerHTML = "";
        (data.extensions || []).forEach((name) => {
          const option = document.createElement("option");
          option.value = name;
          option.textContent = name;
          extensionName.appendChild(option);
        });
        if (previous && [...extensionName.options].some((option) => option.value === previous)) {
          extensionName.value = previous;
        }
      }
    });
  </script>
</body>
</html>`;
    }
}
function workspaceFolder() {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}
function emptyCreds() {
    return {
        infobasePath: "",
        user: "",
        password: "",
        platformVersion: "",
        includeExtensions: true
    };
}
function vscodeDir(folder) {
    return path.join(folder, ".vscode");
}
function credsPath(folder) {
    return path.join(vscodeDir(folder), CREDS_FILE);
}
function logPathFor(folder) {
    return path.join(vscodeDir(folder), LOG_FILE);
}
function migrateCreds(folder) {
    const next = credsPath(folder);
    const legacy = path.join(folder, LEGACY_CREDS);
    if (fs.existsSync(next) || !fs.existsSync(legacy)) {
        return;
    }
    fs.mkdirSync(vscodeDir(folder), { recursive: true });
    fs.writeFileSync(next, fs.readFileSync(legacy));
}
function ensureGitignore(folder) {
    const gitignore = path.join(folder, ".gitignore");
    const lines = [".vscode/onec-xml-sync.json", ".vscode/onec-xml-sync.log"];
    if (!fs.existsSync(gitignore)) {
        fs.writeFileSync(gitignore, `${lines.join("\n")}\n`, "utf8");
        return;
    }
    const existing = new Set(fs.readFileSync(gitignore, "utf8").split(/\r?\n/).map((line) => line.trim()));
    const missing = lines.filter((line) => !existing.has(line));
    if (missing.length === 0) {
        return;
    }
    let text = fs.readFileSync(gitignore, "utf8");
    if (text.length > 0 && !text.endsWith("\n")) {
        text += "\n";
    }
    fs.writeFileSync(gitignore, `${text}${missing.join("\n")}\n`, "utf8");
}
function readCreds(folder) {
    const file = credsPath(folder);
    if (!fs.existsSync(file)) {
        return emptyCreds();
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        return {
            infobasePath: typeof parsed.infobasePath === "string" ? parsed.infobasePath : "",
            user: typeof parsed.user === "string" ? parsed.user : "",
            password: typeof parsed.password === "string" ? parsed.password : "",
            platformVersion: typeof parsed.platformVersion === "string" ? parsed.platformVersion : "",
            includeExtensions: parsed.includeExtensions !== false
        };
    }
    catch {
        return emptyCreds();
    }
}
function writeCreds(folder, creds) {
    fs.mkdirSync(vscodeDir(folder), { recursive: true });
    fs.writeFileSync(credsPath(folder), JSON.stringify(creds, null, 2), "utf8");
    ensureGitignore(folder);
}
function setStatus(state, detail, percent) {
    switch (state) {
        case "idle":
            status.text = "$(database) 1C: ожидание";
            status.tooltip = "Выгрузка и загрузка конфигурации 1С";
            status.backgroundColor = undefined;
            break;
        case "running":
            status.text = `$(sync~spin) 1C: ${detail ?? "выполнение"}${percent === undefined ? "" : ` ${percent}%`}`;
            status.tooltip = detail ?? "Выполняется команда Конфигуратора";
            status.backgroundColor = undefined;
            break;
        case "success":
            status.text = "$(check) 1C: готово 100%";
            status.tooltip = detail ?? "Команда завершилась успешно";
            status.backgroundColor = undefined;
            break;
        case "error":
            status.text = "$(error) 1C: ошибка";
            status.tooltip = detail ?? "Команда завершилась с ошибкой";
            status.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
            break;
    }
}
function processName(mode) {
    if (mode === "dump") {
        return "Выгрузка конфигурации";
    }
    if (mode === "load") {
        return "Загрузка конфигурации";
    }
    if (mode === "update") {
        return "Обновление базы данных";
    }
    if (mode === "dumpExtension") {
        return "Выгрузка расширения";
    }
    if (mode === "loadExtension") {
        return "Загрузка расширения";
    }
    if (mode === "updateExtension") {
        return "Обновление расширения";
    }
    return "Публикация мобильного приложения";
}
class ProgressPty {
    writeEmitter = new vscode.EventEmitter();
    closeEmitter = new vscode.EventEmitter();
    onDidWrite = this.writeEmitter.event;
    onDidClose = this.closeEmitter.event;
    open() { }
    close() { }
    clear() {
        this.writeEmitter.fire("\x1b[2J\x1b[H");
    }
    render(name, percent) {
        const width = 28;
        const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
        const bar = "█".repeat(filled) + "░".repeat(width - filled);
        this.writeEmitter.fire(`\x1b[2K\r${name}  \x1b[32m${bar}\x1b[0m  ${String(percent).padStart(3, " ")}%`);
    }
    finish() {
        this.writeEmitter.fire("\r\n");
    }
}
function showProgress(name, percent, clear = false) {
    if (!progressPty || !progressTerminal || progressTerminal.exitStatus) {
        progressPty = new ProgressPty();
        progressTerminal = vscode.window.createTerminal({ name: "1C", pty: progressPty });
    }
    progressTerminal.show(true);
    if (clear) {
        progressPty.clear();
    }
    progressPty.render(name, percent);
}
function infobaseLocked(text) {
    return /заблок|уже открыт|database is locked|infobase is locked|база данных занят/i.test(text);
}
function titleOf(mode) {
    if (mode === "dump") {
        return "Выгрузить конфигурацию в файлы";
    }
    if (mode === "load") {
        return "Загрузить конфигурацию из файлов";
    }
    if (mode === "update") {
        return "Обновить базу данных";
    }
    if (mode === "dumpExtension") {
        return "Выгрузить расширение в проект";
    }
    if (mode === "loadExtension") {
        return "Загрузить расширение в базу";
    }
    if (mode === "updateExtension") {
        return "Обновить расширение в базе";
    }
    return "Опубликовать МП";
}
function connectionArgs(settings) {
    const args = ["DESIGNER"];
    if (isServerInfobase(settings.infobasePath)) {
        args.push("/S", settings.infobasePath);
    }
    else {
        args.push("/F", settings.infobasePath);
    }
    if (settings.user) {
        args.push("/N", settings.user);
        if (settings.password) {
            args.push("/P", settings.password);
        }
    }
    return args;
}
function debugAlive() {
    return Boolean(debugChild && debugChild.exitCode === null && !debugChild.killed && debugChild.pid);
}
async function startDebug() {
    const name = "Запуск отладки";
    showProgress(name, 0, true);
    if (debugAlive()) {
        showProgress(name, 100);
        progressPty?.finish();
        void vscode.window.showInformationMessage(`Отладка уже запущена (PID ${debugChild?.pid}). Второй Конфигуратор не запускается.`);
        return;
    }
    const folder = workspaceFolder();
    if (!folder) {
        void vscode.window.showErrorMessage("Откройте папку проекта.");
        return;
    }
    const settings = await resolveSettings(folder);
    if (!settings) {
        return;
    }
    const args = connectionArgs(settings);
    showProgress(name, 30);
    let child;
    try {
        child = (0, child_process_1.spawn)(settings.platformPath, args, {
            windowsHide: false,
            stdio: "ignore",
            detached: false
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(message);
        return;
    }
    debugChild = child;
    child.on("exit", () => {
        if (debugChild === child) {
            debugChild = undefined;
        }
    });
    try {
        await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("spawn", () => resolve());
        });
    }
    catch (error) {
        debugChild = undefined;
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(message);
        void vscode.window.showErrorMessage(message);
        return;
    }
    if (child.pid) {
        minimizeDesigner(child.pid);
    }
    showProgress(name, 100);
    progressPty?.finish();
    output.appendLine(`Запуск отладки, PID ${child.pid}. Окно сразу сворачивается: ShowWindow SW_SHOWMINIMIZED (2) и SW_MINIMIZE (6).`);
    output.appendLine(redactedCommandLine(settings.platformPath, args));
    void vscode.window.showInformationMessage(`Конфигуратор запущен свёрнутым, PID ${child.pid}.`);
}
function minimizeDesigner(pid) {
    if (debugMinimizeTimer) {
        clearInterval(debugMinimizeTimer);
    }
    const run = () => {
        if (process.platform !== "win32") {
            return;
        }
        const script = [
            "Add-Type -TypeDefinition @'",
            "using System;",
            "using System.Runtime.InteropServices;",
            "public class OnecWin {",
            "  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);",
            "  [DllImport(\"user32.dll\")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);",
            "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);",
            "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
            "  public static void Min(uint target) {",
            "    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == target) { ShowWindow(h, 2); ShowWindow(h, 6); } return true; }, IntPtr.Zero);",
            "  }",
            "}",
            "'@",
            `[OnecWin]::Min(${pid})`
        ].join("\n");
        (0, child_process_1.spawn)("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], {
            windowsHide: true,
            stdio: "ignore"
        });
    };
    run();
    let tries = 0;
    debugMinimizeTimer = setInterval(() => {
        tries += 1;
        if (!debugAlive() || debugChild?.pid !== pid || tries > 12) {
            if (debugMinimizeTimer) {
                clearInterval(debugMinimizeTimer);
                debugMinimizeTimer = undefined;
            }
            return;
        }
        run();
    }, 250);
}
async function stopDebug() {
    const name = "Прекратить отладку";
    showProgress(name, 0, true);
    if (!debugAlive() || !debugChild?.pid) {
        showProgress(name, 100);
        progressPty?.finish();
        void vscode.window.showInformationMessage("Нет Конфигуратора, запущенного отладкой.");
        return;
    }
    const pid = debugChild.pid;
    if (debugMinimizeTimer) {
        clearInterval(debugMinimizeTimer);
        debugMinimizeTimer = undefined;
    }
    showProgress(name, 50);
    try {
        debugChild.kill();
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(message);
        return;
    }
    showProgress(name, 100);
    progressPty?.finish();
    output.appendLine(`Прекратить отладку: закрыт только PID ${pid}.`);
    void vscode.window.showInformationMessage(`Конфигуратор отладки закрыт (PID ${pid}).`);
}
function extensionListFile() {
    return path.join(os.tmpdir(), "onec-xml-sync-extensions.txt");
}
function parseExtensionNames(text) {
    const names = text
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    return [...new Set(names)];
}
async function refreshExtensionsFromInfobase(reportErrors) {
    if (running) {
        if (reportErrors) {
            void vscode.window.showWarningMessage("Уже выполняется команда Конфигуратора.");
        }
        return;
    }
    const folder = workspaceFolder();
    if (!folder) {
        if (reportErrors) {
            void vscode.window.showErrorMessage("Откройте папку проекта.");
        }
        return;
    }
    const creds = readCreds(folder);
    if (!creds.infobasePath.trim()) {
        if (reportErrors) {
            void vscode.window.showErrorMessage("Укажите путь к базе и нажмите «Сохранить».");
        }
        return;
    }
    const config = vscode.workspace.getConfiguration("onec");
    let platformPath = (config.get("platformPath") ?? "").trim() || findPlatformExecutable() || "";
    if (!platformPath) {
        if (!reportErrors) {
            return;
        }
    }
    const settings = await resolveSettings(folder);
    if (!settings) {
        return;
    }
    const listFile = extensionListFile();
    try {
        fs.rmSync(listFile, { force: true });
    }
    catch {
        // файл списка создаст Конфигуратор
    }
    const args = ["DESIGNER", "/DisableStartupDialogs"];
    if (isServerInfobase(settings.infobasePath)) {
        args.push("/S", settings.infobasePath);
    }
    else {
        args.push("/F", settings.infobasePath);
    }
    if (settings.user) {
        args.push("/N", settings.user);
        if (settings.password) {
            args.push("/P", settings.password);
        }
    }
    args.push("/Out", listFile, "/DumpDBCfgList", "-AllExtensions");
    const title = "Список расширений";
    running = true;
    setStatus("running", title, 0);
    showProgress(title, 0, true);
    output.appendLine("");
    output.appendLine("--- Список расширений ---");
    output.appendLine(redactedCommandLine(settings.platformPath, args));
    try {
        const result = await runDesigner(settings.platformPath, args, new vscode.CancellationTokenSource().token);
        const listed = fs.existsSync(listFile) ? fs.readFileSync(listFile, "utf8") : "";
        if (result.code !== 0) {
            const message = `Конфигуратор завершился с кодом ${result.code}.`;
            output.appendLine(message);
            output.appendLine(listed);
            setStatus("error", message);
            if (reportErrors) {
                void vscode.window.showErrorMessage(`${message}\n${tailOf(listed || result.text)}`.trim());
            }
            return;
        }
        viewProvider?.setExtensions(parseExtensionNames(listed));
        showProgress(title, 100);
        progressPty?.finish();
        setStatus("success", "Список расширений обновлён");
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(message);
        setStatus("error", message);
        if (reportErrors) {
            void vscode.window.showErrorMessage(message);
        }
    }
    finally {
        running = false;
    }
}
async function run(mode, extensionName) {
    if (running) {
        void vscode.window.showWarningMessage("Уже выполняется команда Конфигуратора.");
        return;
    }
    const folder = workspaceFolder();
    if (!folder) {
        void vscode.window.showErrorMessage("Откройте папку проекта: в неё выгружаются и из неё загружаются XML-файлы.");
        return;
    }
    const settings = await resolveSettings(folder);
    if (!settings) {
        return;
    }
    const includeExtensions = readCreds(folder).includeExtensions;
    if ((mode === "dumpExtension" || mode === "loadExtension" || mode === "updateExtension") && !extensionName) {
        void vscode.window.showErrorMessage("Выберите расширение в списке. Список берётся из каталогов внутри extensions/.");
        return;
    }
    const title = titleOf(mode);
    const barName = processName(mode);
    const logPath = logPathFor(folder);
    fs.mkdirSync(vscodeDir(folder), { recursive: true });
    ensureGitignore(folder);
    const args = buildDesignerArgs(mode, folder, logPath, settings, includeExtensions, extensionName ?? "");
    const previousLog = fs.existsSync(logPath) ? fs.readFileSync(logPath) : Buffer.alloc(0);
    running = true;
    setStatus("running", title, 0);
    showProgress(barName, 0, true);
    output.appendLine("");
    output.appendLine(`--- ${title} ---`);
    if (mode === "publish") {
        output.appendLine("Документированный ключ 8.3/8.5 — /MobileAppUpdatePublication. Он не принимает имя, веб-сервер и каталог и только обновляет публикацию, уже созданную в Конфигураторе. Если публикации нет, 1cv8 завершится с ошибкой, её текст попадёт в журнал. Файл default.vrd этим ключом не создаётся.");
    }
    output.appendLine(redactedCommandLine(settings.platformPath, args));
    const ok = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title,
        cancellable: true
    }, async (progress, token) => {
        let reported = 0;
        const tick = () => {
            if (reported >= PROGRESS_CAP_WHILE_RUNNING) {
                return;
            }
            const step = 2;
            reported += step;
            const shown = Math.min(reported, PROGRESS_CAP_WHILE_RUNNING);
            progress.report({ increment: step });
            setStatus("running", title, shown);
            showProgress(barName, shown);
        };
        tick();
        const timer = setInterval(tick, 1200);
        try {
            const result = await runDesigner(settings.platformPath, args, token);
            const designerLog = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
            const stamped = `[${new Date().toISOString()}] ${redactedCommandLine(settings.platformPath, args)}\nкод выхода: ${result.code}\n${designerLog}`;
            fs.writeFileSync(logPath, Buffer.concat([previousLog, Buffer.from(stamped, "utf8")]));
            output.appendLine(stamped);
            if (result.code === 0) {
                progress.report({ increment: Math.max(0, 100 - reported) });
                setStatus("running", title, 100);
                showProgress(barName, 100);
                progressPty?.finish();
                return true;
            }
            progressPty?.finish();
            const locked = infobaseLocked(`${designerLog}\n${result.text}`);
            const message = locked
                ? `Конфигуратор завершился с кодом ${result.code}. Информационная база заблокирована. Закройте Конфигуратор и повторите команду.`
                : `Конфигуратор завершился с кодом ${result.code}.`;
            setStatus("error", message);
            const tail = tailOf(designerLog || result.text);
            void vscode.window.showErrorMessage(`${message}\n${tail}`.trim(), "Показать журнал").then((choice) => {
                if (choice) {
                    output.show(true);
                }
            });
            return false;
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            output.appendLine(message);
            setStatus("error", message);
            void vscode.window.showErrorMessage(message);
            return false;
        }
        finally {
            clearInterval(timer);
        }
    });
    running = false;
    if (ok) {
        const done = mode === "dump"
            ? "Конфигурация выгружена в файлы проекта."
            : mode === "load"
                ? "Конфигурация загружена в информационную базу. Откройте Конфигуратор, чтобы увидеть изменения."
                : mode === "update"
                    ? "База данных обновлена."
                    : mode === "dumpExtension"
                        ? `Расширение «${extensionName}» выгружено в свою папку.`
                        : mode === "loadExtension"
                            ? `Расширение «${extensionName}» загружено из своей папки.`
                            : mode === "updateExtension"
                                ? `База данных расширения «${extensionName}» обновлена.`
                                : "Команда /MobileAppUpdatePublication завершилась с кодом 0. Обновлена уже существующая публикация. Создание виртуального каталога из полей панели эта команда не выполняет.";
        output.appendLine(done);
        setStatus("success", done);
        void vscode.window.showInformationMessage(done);
        setTimeout(() => {
            if (!running) {
                setStatus("idle");
            }
        }, 8000);
    }
}
function buildDesignerArgs(mode, workspacePath, logPath, settings, includeExtensions, extensionName) {
    const args = ["DESIGNER", "/DisableStartupDialogs"];
    if (isServerInfobase(settings.infobasePath)) {
        args.push("/S", settings.infobasePath);
    }
    else {
        args.push("/F", settings.infobasePath);
    }
    if (settings.user) {
        args.push("/N", settings.user);
        if (settings.password) {
            args.push("/P", settings.password);
        }
    }
    args.push("/Out", logPath);
    if (mode === "dump") {
        args.push("/DumpConfigToFiles", workspacePath, "-Format", "Hierarchical");
        if (includeExtensions) {
            args.push("-AllExtensions");
        }
    }
    else if (mode === "load") {
        args.push("/LoadConfigFromFiles", workspacePath);
        if (includeExtensions) {
            args.push("-AllExtensions");
        }
    }
    else if (mode === "dumpExtension") {
        args.push("/DumpConfigToFiles", workspacePath, "-Format", "Hierarchical", "-Extension", extensionName);
    }
    else if (mode === "loadExtension") {
        args.push("/LoadConfigFromFiles", workspacePath, "-Format", "Hierarchical", "-Extension", extensionName);
    }
    else if (mode === "updateExtension") {
        args.push("/UpdateDBCfg", "-Extension", extensionName);
    }
    else if (mode === "update") {
        args.push("/UpdateDBCfg");
    }
    else {
        args.push("/MobileAppUpdatePublication");
    }
    return args;
}
function isServerInfobase(value) {
    return /srvr\s*=/i.test(value);
}
function redactedCommandLine(platformPath, args) {
    const safe = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "/P" && i + 1 < args.length) {
            safe.push("/P", "***");
            i++;
            continue;
        }
        safe.push(quoteArg(args[i]));
    }
    return [quoteArg(platformPath), ...safe].join(" ");
}
function quoteArg(value) {
    if (/[\s"]/.test(value)) {
        return `"${value.replace(/"/g, '\\"')}"`;
    }
    return value;
}
function runDesigner(platformPath, args, token) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = (0, child_process_1.spawn)(platformPath, args, { windowsHide: true });
        }
        catch (error) {
            reject(error);
            return;
        }
        let settled = false;
        const chunks = [];
        const append = (buf) => {
            const text = decodeOutput(buf);
            chunks.push(text);
            output.append(text);
        };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        child.on("error", (error) => {
            if (settled) {
                return;
            }
            settled = true;
            reject(error);
        });
        const onCancel = () => {
            output.appendLine("Отменено пользователем.");
            child.kill();
        };
        token.onCancellationRequested(onCancel);
        child.on("close", (code) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve({ code: code ?? 1, text: chunks.join("") });
        });
    });
}
function decodeOutput(buf) {
    return buf.toString("utf8");
}
function tailOf(text) {
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    return lines.slice(-TAIL_LINES).join("\n");
}
async function resolveSettings(folder) {
    const config = vscode.workspace.getConfiguration("onec");
    let platformPath = (config.get("platformPath") ?? "").trim();
    const creds = readCreds(folder);
    if (!platformPath) {
        platformPath = findPlatformExecutable() ?? "";
    }
    if (!platformPath) {
        const picked = await vscode.window.showInputBox({
            title: "Платформа 1С",
            prompt: "Укажите путь к 1cv8.exe",
            placeHolder: "C:\\Program Files\\1cv8\\8.3.xx.xxxx\\bin\\1cv8.exe",
            ignoreFocusOut: true
        });
        if (!picked?.trim()) {
            return undefined;
        }
        platformPath = picked.trim();
        await config.update("platformPath", platformPath, vscode.ConfigurationTarget.Workspace);
    }
    if (!creds.infobasePath.trim()) {
        void vscode.window.showErrorMessage("Укажите путь к базе в панели 1C XML и нажмите «Сохранить».");
        return undefined;
    }
    return {
        platformPath,
        infobasePath: creds.infobasePath.trim(),
        user: creds.user.trim(),
        password: creds.password
    };
}
function listPlatforms() {
    const roots = [
        process.env.ProgramW6432 ? path.join(process.env.ProgramW6432, "1cv8") : undefined,
        process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, "1cv8") : undefined,
        process.env["PROGRAMFILES(X86)"] ? path.join(process.env["PROGRAMFILES(X86)"], "1cv8") : undefined,
        "C:\\Program Files\\1cv8",
        "C:\\Program Files (x86)\\1cv8"
    ].filter((value) => Boolean(value));
    const found = [];
    const seenRoots = new Set();
    const seenVersions = new Set();
    for (const root of roots) {
        const key = root.toLowerCase();
        if (seenRoots.has(key) || !fs.existsSync(root)) {
            continue;
        }
        seenRoots.add(key);
        let entries;
        try {
            entries = fs.readdirSync(root, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) {
                continue;
            }
            const exe = path.join(root, entry.name, "bin", "1cv8.exe");
            const label = versionLabel(entry.name);
            if (!label || seenVersions.has(label) || !fs.existsSync(exe)) {
                continue;
            }
            seenVersions.add(label);
            found.push({ version: parseVersion(label), label, exe });
        }
    }
    found.sort((a, b) => compareVersion(b.version, a.version));
    return found.map((item) => ({ version: item.label, exe: item.exe }));
}
function versionLabel(name) {
    const match = name.match(/(\d+(?:\.\d+)+)/);
    return match?.[1];
}
async function launchVisible(mode, version, client) {
    const title = client === "thin"
        ? "Запустить тонкий клиент"
        : client === "thick"
            ? "Запустить толстый клиент"
            : "Запустить конфигуратор";
    showProgress(title, 0, true);
    const folder = workspaceFolder();
    if (!folder) {
        void vscode.window.showErrorMessage("Откройте папку проекта.");
        return;
    }
    const creds = readCreds(folder);
    if (!creds.infobasePath.trim()) {
        void vscode.window.showErrorMessage("Укажите путь к базе и нажмите «Сохранить».");
        return;
    }
    const platforms = listPlatforms();
    const picked = platforms.find((item) => item.version === version) ?? platforms[0];
    if (!picked) {
        void vscode.window.showErrorMessage("На этом компьютере не найден 1cv8.exe в Program Files\\1cv8.");
        return;
    }
    if (picked.version !== creds.platformVersion) {
        writeCreds(folder, { ...creds, platformVersion: picked.version });
    }
    const exe = path.join(path.dirname(picked.exe), client === "thin" ? "1cv8c.exe" : "1cv8.exe");
    if (!fs.existsSync(exe)) {
        void vscode.window.showErrorMessage(`Не найден ${exe}`);
        return;
    }
    const args = [mode];
    if (isServerInfobase(creds.infobasePath)) {
        args.push("/S", creds.infobasePath.trim());
    }
    else {
        args.push("/F", creds.infobasePath.trim());
    }
    if (creds.user.trim()) {
        args.push("/N", creds.user.trim());
        if (creds.password) {
            args.push("/P", creds.password);
        }
    }
    showProgress(title, 40);
    let child;
    try {
        child = (0, child_process_1.spawn)(exe, args, { windowsHide: false, stdio: "ignore" });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(message);
        return;
    }
    try {
        await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("spawn", () => resolve());
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(message);
        return;
    }
    showProgress(title, 100);
    progressPty?.finish();
    output.appendLine(`${title}: ${picked.version}, окно видимое.`);
    output.appendLine(redactedCommandLine(exe, args));
}
function findPlatformExecutable() {
    return listPlatforms()[0]?.exe;
}
function parseVersion(name) {
    const match = name.match(/(\d+(?:\.\d+)*)/);
    if (!match) {
        return [0];
    }
    return match[1].split(".").map((part) => Number.parseInt(part, 10) || 0);
}
function compareVersion(a, b) {
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0) {
            return diff;
        }
    }
    return 0;
}
//# sourceMappingURL=extension.js.map