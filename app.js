const { app, BrowserWindow, ipcMain, globalShortcut } = require('electron');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { autoUpdater } = require('electron-updater');

const SUPABASE_URL = "https://nfownomyfavyygnkxzsn.supabase.co/"; 
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5mb3dub215ZmF2eXlnbmt4enNuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQzODkxMTUsImV4cCI6MjA5OTk2NTExNX0.ovFTnZZ1UU_VusnGK7PLnog9mXrCyk2CsqoaRCX21ac";
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const { exec, spawn } = require('child_process');
const koffi = require('koffi');
const fs = require('fs');
const os = require('os');

let mainWindow = null;
let loadingWindow = null; 
let clickInterval = null;
let liveRecordProcess = null;
let normalClickInterval = null;
let macroProcess = null;
let isPlayingMacro = false;
let macroEvents = [];

// File path for saving settings permanently
const settingsPath = path.join(app.getPath('userData'), 'settings.json');

// Default App Settings
let appSettings = {
    hotkeys: {
        startClick: 'F8',
        stopAll: 'F6',
        macroRecord: 'F7'
    },
    keyboardOpt: {
        turboEnabled: false,
        turboRate: 10,
        bounceEnabled: false,
        bounceDelay: 300,
        inputDelayEnabled: false,
        inputDelay: 50
    },
    clickerDefaults: {
        mouseBtn: 'left',
        clickType: 'single',
        repeatUntilStopped: true,
        repeatTimes: 1,
        currentLocation: true,
        x: 0,
        y: 0,
        hours: 0,
        minutes: 0,
        seconds: 0,
        milliseconds: 100,
        useOffset: false,
        offsetMax: 40
    },
    macroDefaults: {
        speed: 1.0,
        loop: false,
        includeMove: true
    }
};

// Internal trackers for filtering logic
let lastKeyTimes = {};
let keyCooldowns = {};

// Load settings from file if it exists
function loadSettings() {
    try {
        if (fs.existsSync(settingsPath)) {
            const data = fs.readFileSync(settingsPath, 'utf8');
            const savedData = JSON.parse(data);
            
            // 1. Indlæs dine eksisterende clicker/hotkey indstillinger (Deep merge)
            appSettings = {
                hotkeys: { ...appSettings.hotkeys, ...savedData.hotkeys },
                keyboardOpt: { ...appSettings.keyboardOpt, ...savedData.keyboardOpt },
                clickerDefaults: { ...appSettings.clickerDefaults, ...savedData.clickerDefaults },
                macroDefaults: { ...appSettings.macroDefaults, ...savedData.macroDefaults }
            };
            console.log('Settings loaded successfully from:', settingsPath);

            // 2. HENT DEN GEMTE LICENSNØGLE HVIS DEN FINDES
            if (savedData.licenseKey) {
                console.log('Gemt licensnøgle fundet. Verificerer...');
                setTimeout(() => {
                    autoVerifySavedKey(savedData.licenseKey);
                }, 1000); // Venter lige 1 sekund, så appen er helt klar
            }
        }
    } catch (e) {
        console.error('Failed to load settings:', e);
    }
}
    




// Save settings to file
function saveSettings() {
    try {
        fs.writeFileSync(settingsPath, JSON.stringify(appSettings, null, 4), 'utf8');
    } catch (e) {
        console.error('Failed to save settings:', e);
    }
}

// Load Windows User32 API functions safely via Koffi
const user32 = koffi.load('user32.dll');
const PostMessageA = user32.func('int __stdcall PostMessageA(long hwnd, unsigned int msg, long wparam, long lparam)');
const mouse_event = user32.func('void __stdcall mouse_event(uint32 dwFlags, uint32 dx, uint32 dy, uint32 dwData, ulong dwExtraInfo)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)');

const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;

const MOUSEEVENTF_LEFTDOWN   = 0x0002;
const MOUSEEVENTF_LEFTUP     = 0x0004;
const MOUSEEVENTF_RIGHTDOWN  = 0x0008;
const MOUSEEVENTF_RIGHTUP    = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP   = 0x0040;

const KEYEVENTF_KEYUP = 0x0002;

process.on('uncaughtException', (err) => {
    console.error('Core Exception Tracked:', err);
});

function handleOptimizedHotkey(action, keyName) {
    const now = Date.now();

    // 1. Bounce Keys Optimization
    if (appSettings.keyboardOpt.bounceEnabled && lastKeyTimes[keyName]) {
        if (now - lastKeyTimes[keyName] < appSettings.keyboardOpt.bounceDelay) {
            if (mainWindow) mainWindow.webContents.send('status-update', `⚡ Keyboard Opt: Ignored bounce on [${keyName}]`);
            return; 
        }
    }
    
    // 2. Turbo Rate Optimization
    if (appSettings.keyboardOpt.turboEnabled && keyCooldowns[keyName]) {
        if (now - keyCooldowns[keyName] < appSettings.keyboardOpt.turboRate) {
            return; 
        }
    }

    lastKeyTimes[keyName] = now;
    keyCooldowns[keyName] = now;

    // 3. Input Delay Optimization
    if (appSettings.keyboardOpt.inputDelayEnabled && appSettings.keyboardOpt.inputDelay > 0) {
        setTimeout(() => {
            if (mainWindow) mainWindow.webContents.send('global-hotkey-trigger', action);
        }, appSettings.keyboardOpt.inputDelay);
    } else {
        if (mainWindow) mainWindow.webContents.send('global-hotkey-trigger', action);
    }
}

function registerGlobalHotkeys() {
    globalShortcut.unregisterAll();

    // 1. START HOTKEY
    globalShortcut.register(appSettings.hotkeys.startClick, () => {
        handleOptimizedHotkey('start', appSettings.hotkeys.startClick);
    });

    // 2. STOP HOTKEY
    globalShortcut.register(appSettings.hotkeys.stopAll, () => {
        handleOptimizedHotkey('stop', appSettings.hotkeys.stopAll);
    });

    // 3. MACRO RECORD TOGGLE HOTKEY
    globalShortcut.register(appSettings.hotkeys.macroRecord, () => {
        handleOptimizedHotkey('macro-toggle', appSettings.hotkeys.macroRecord);
    });
}

function createLoadingWindow() {
    loadingWindow = new BrowserWindow({
        width: 450,
        height: 350,
        frame: false, 
        transparent: true,
        resizable: false,
        alwaysOnTop: true,
        icon: path.join(__dirname, 'icon.ico'),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });

    const loginHtml = `
    <!DOCTYPE html>
    <html>
    <head>
        <style>
            body {
                background: #0c0c14; border: 2px solid #ff0055; color: #d1d1d6;
                font-family: 'Consolas', monospace; text-align: center; padding: 30px; margin: 0;
            }
            h2 { color: #ff0055; margin-top: 10px; letter-spacing: 2px; text-transform: uppercase;}
            input {
                width: 80%; padding: 10px; background: #050508; border: 1px solid #2d2d3d;
                color: #fff; font-size: 16px; text-align: center; margin-top: 20px; outline: none; letter-spacing: 2px;
            }
            input:focus { border-color: #ff0055; }
            button {
                background: #ff0055; color: white; border: none; padding: 12px 25px;
                margin-top: 20px; font-weight: bold; cursor: pointer; text-transform: uppercase; width: 85%;
            }
            button:hover { background: white; color: black; }
            #error-msg { color: #ff0055; font-size: 12px; margin-top: 15px; font-weight: bold; }
            #success-msg { color: #00ffaa; font-size: 12px; margin-top: 15px; font-weight: bold; }
        </style>
    </head>
    <body>
        <h2>TinyClicker Pro</h2>
        <div style="font-size: 11px; color: #a0a0a5;">ENTER YOUR 12-DIGIT LICENSE KEY</div>
        <input type="text" id="keyInput" placeholder="XXXX-XXXX-XXXX" maxlength="12">
        <button onclick="login()">Verify Key</button>
        <div id="error-msg"></div>
        <div id="success-msg"></div>

        <script>
            const { ipcRenderer } = require('electron');
            
            function login() {
                const key = document.getElementById('keyInput').value;
                if(key.length < 12) {
                    document.getElementById('error-msg').innerText = "Key must be 12 characters!";
                    return;
                }
                document.getElementById('error-msg').innerText = "";
                document.getElementById('success-msg').innerText = "Checking license...";
                ipcRenderer.send('verify-password', key);
            }

            ipcRenderer.on('verify-result', (event, result) => {
                if(result.success) {
                    document.getElementById('error-msg').innerText = "";
                    document.getElementById('success-msg').innerText = "🔑 ACCESS GRANTED! Launching...";
                } else {
                    document.getElementById('success-msg').innerText = "";
                    document.getElementById('error-msg').innerText = "❌ " + result.reason;
                }
            });
        </script>
    </body>
    </html>
    `;

loadingWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(loginHtml));
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        show: false, 
        icon: path.join(__dirname, 'icon.ico'),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });

    mainWindow.setMenu(null); 

    mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
} 

app.whenReady().then(() => {
    try {
        loadSettings(); 
    } catch(e) { 
        console.error("Error loading settings:", e); 
    }

    // 1. Åbn login-vinduet (det bliver nu stående indtil koden er godkendt)
    createLoadingWindow(); 

    // 2. Gør hovedvinduet klar i baggrunden (vises FØRST når login er godkendt)
    try {
        createWindow();        
        registerGlobalHotkeys();
    } catch (error) {
        console.error("Error creating main window:", error);
    }

autoUpdater.checkForUpdatesAndNotify();

    // Hvad skal der ske, når en opdatering er downloadet færdig:
    autoUpdater.on('update-downloaded', () => {
        // Fortæl autoUpdater at den skal genstarte appen og installere opdateringen med det samme
        autoUpdater.quitAndInstall();
    });

    createLoadingWindow(); 

    try {
        createWindow();        
        registerGlobalHotkeys();
    } catch (error) {
        console.error("Error creating main window:", error);
    }
});



const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="UTF-8">
        <title>TinyClicker Pro</title>
        <style>
            body { 
                font-family: 'Consolas', 'Courier New', Courier, monospace;
                background-color: #08080c; 
                padding: 25px; 
                margin: 0; 
                font-size: 13px; 
                user-select: none; 
                color: #d1d1d6; 
                letter-spacing: 0.5px;
            }
            
            .header-container { 
                display: flex;
                align-items: center; 
                justify-content: space-between; 
                margin-bottom: 25px; 
                border-bottom: 1px solid #3a3a4a; 
                padding-bottom: 15px;
            }
            
            .app-title { 
                font-size: 20px;
                font-weight: bold; 
                color: #ff0055;
                letter-spacing: 3px;
                text-transform: uppercase;
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .app-title::before {
                content: '⌖';
                color: #ff0055;
                font-size: 22px;
            }
            
            .nav-tabs { display: flex; gap: 4px; }
            .tab-btn { 
                padding: 8px 16px;
                background: #12121a; 
                border: 1px solid #2d2d3d; 
                color: #8e8e93; 
                font-family: inherit;
                font-weight: bold; 
                border-radius: 0px; 
                cursor: pointer; 
                text-transform: uppercase;
                font-size: 11px;
                letter-spacing: 1px;
            }
            .tab-btn:hover {
                border-color: #ff0055;
                color: #fff;
            }
            .tab-btn.active { 
                background: #ff0055;
                color: #ffffff; 
                border-color: #ff0055; 
            }
            
            .wrapper { display: flex; gap: 20px; max-width: 1100px; }
            
            .sidebar, .main-content { 
                flex: 1;
                background: #0c0c14; 
                padding: 20px; 
                border: 1px solid #2d2d3d; 
                border-radius: 0px;
            }
            
            .tab-content { display: none; }
            .tab-content.active { display: block; }
            
            .main-btn { 
                width: 100%;
                padding: 12px; 
                background: #ff0055; 
                color: #ffffff; 
                border: 1px solid #ff0055; 
                font-family: inherit;
                font-weight: bold; 
                border-radius: 0px; 
                margin-bottom: 15px; 
                cursor: pointer;
                font-size: 12px; 
                text-transform: uppercase;
                letter-spacing: 1px;
                transition: background 0.1s ease, color 0.1s ease;
            }
            .main-btn:hover { 
                background: #ffffff;
                color: #000000; 
                border-color: #ffffff; 
            }
            .btn-secondary { background: #12121a; border: 1px solid #2d2d3d; color: #d1d1d6; }
            .btn-secondary:hover { border-color: #a0a0a5; background: #1a1a26; }
            
            .btn-start { background: #00ffaa; color: #000000; border-color: #00ffaa; }
            .btn-record { background: #ffaa00; color: #000000; border-color: #ffaa00; }
            .btn-recording { background: #ff0000; color: #ffffff; border-color: #ff0000; }
            .btn-danger { background: #b00020; color: #fff; border: 1px solid #b00020; }
            .btn-danger:hover { background: #ff0000; border-color: #ff0000; }
            
            fieldset { 
                border: 1px solid #2d2d3d;
                border-radius: 0px; 
                padding: 15px; 
                margin-bottom: 20px; 
                background: #0e0e16; 
            }
            legend { 
                font-weight: bold;
                color: #ff0055; 
                padding: 0 6px; 
                font-size: 11px; 
                text-transform: uppercase; 
                letter-spacing: 1px;
            }
            
            .row { display: flex; align-items: center; margin-bottom: 12px; }
            .row label { flex: 1; color: #a0a0a5; font-weight: bold; text-transform: uppercase; font-size: 11px; }
            
            .row input[type="text"], .row input[type="number"], select { 
                width: 140px;
                padding: 6px; 
                background: #050508; 
                border: 1px solid #2d2d3d; 
                border-radius: 0px; 
                text-align: center; 
                color: #ffffff; 
                font-family: inherit;
                outline: none;
            }
            .row input:focus, select:focus { border-color: #ff0055; }
            
            .time-inputs { display: flex; align-items: center; gap: 8px; }
            .time-inputs input { 
                width: 55px;
                background: #050508; 
                border: 1px solid #2d2d3d; 
                color: #fff; 
                padding: 6px; 
                border-radius: 0px; 
                text-align: center; 
                font-family: inherit;
            }
            
            .status-log { 
                background: #050508;
                border: 1px solid #2d2d3d; 
                padding: 10px; 
                border-radius: 0px; 
                height: 180px; 
                overflow-y: auto; 
                font-family: inherit; 
                color: #00ffaa; 
                font-size: 11px; 
                line-height: 1.5;
                scrollbar-width: none;
            }
            .status-log::-webkit-scrollbar { display: none; }
            
            .radio-group { display: flex; gap: 15px; align-items: center; }
            .radio-group input { margin-right: 5px; accent-color: #ff0055; }
            
            .hotkey-input { 
                cursor: pointer;
                font-weight: bold; 
                color: #00ffaa !important; 
                background: #0e0e16 !important; 
                border: 1px dashed #ff0055 !important; 
                border-radius: 0px !important;
            }
            
            .toggle-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px; }
            .toggle-row label { color: #a0a0a5; font-weight: bold; text-transform: uppercase; font-size: 11px; }
            .toggle-row input[type="checkbox"] { accent-color: #ff0055; }
            
            p.info-text { font-size: 11px; color: #ff0055; margin: 0 0 10px 0; line-height: 1.4; }
        </style>
    </head>
    <body>
        <div class="header-container">
            <div class="app-title">TinyClicker Pro</div>
            <div class="nav-tabs">
                <button class="tab-btn active" id="btnOldMode" onclick="switchTab('old')">Normal Auto Clicker</button>
                <button class="tab-btn" id="btnNewMode" onclick="switchTab('new')">Targeted App Clicker</button>
                <button class="tab-btn" id="btnMacroMode" onclick="switchTab('macro')">Macro</button>
                <button class="tab-btn" id="btnKeyboardMode" onclick="switchTab('keyboard')">Keyboard Opt</button>
                <button class="tab-btn" id="btnMouseOptMode" onclick="switchTab('mouseopt')">Mouse Opt</button>
                <button class="tab-btn" id="btnSystemBoostMode" onclick="switchTab('sysboost')">System Boost</button>
            </div>
        </div>
        <div class="wrapper">
            <div class="sidebar">
                
                <div id="contentOldMode" class="tab-content active">
                    <fieldset>
                        <legend>Click Options</legend>
                        <div class="row">
                            <label>Mouse Button:</label>
                            <select id="normMouseBtn" onchange="updateClickerSettings()">
                                <option value="left">Left</option>
                                <option value="right">Right</option>
                                <option value="middle">Middle</option>
                            </select>
                        </div>
                        <div class="row">
                            <label>Click Type:</label>
                            <select id="normClickType" onchange="updateClickerSettings()">
                                <option value="single">Single</option>
                                <option value="double">Double</option>
                            </select>
                        </div>
                    </fieldset>

                    <fieldset>
                        <legend>Click Repeat</legend>
                        <div class="row radio-group">
                            <label><input type="radio" name="repeatType" id="repTimesRadio" onchange="updateClickerSettings()"> Repeat</label>
                            <input type="number" id="normRepTimes" value="1" min="1" style="width: 70px;" onchange="updateClickerSettings()"> <span>times</span>
                        </div>
                        <div class="row radio-group">
                            <label><input type="radio" name="repeatType" id="repUntilStoppedRadio" onchange="updateClickerSettings()"> Repeat until stopped</label>
                        </div>
                    </fieldset>

                    <fieldset>
                        <legend>Cursor Position</legend>
                        <div class="row radio-group">
                            <label><input type="radio" name="posType" id="posCurrentRadio" onchange="updateClickerSettings()"> Current location</label>
                        </div>
                        <div class="row radio-group">
                            <label><input type="radio" name="posType" id="posPickRadio" onchange="updateClickerSettings()"> Pick location</label>
                            <span>X:</span> <input type="number" id="normX" value="0" style="width: 60px;" onchange="updateClickerSettings()">
                            <span>Y:</span> <input type="number" id="normY" value="0" style="width: 60px;" onchange="updateClickerSettings()">
                        </div>
                    </fieldset>
                    
                    <button class="main-btn btn-start" onclick="startNormalClicker()">Start Normal Clicker</button>
                    <button class="main-btn btn-secondary" onclick="stopNormalClicker()">Stop Clicker</button>
                </div>

                <div id="contentNewMode" class="tab-content">
                    <button class="main-btn btn-secondary" onclick="refreshApps()">1. Scan Open Apps / Windows</button>
                    <div class="row">
                        <label>Select Target App:</label>
                        <select id="appTarget" style="width: 180px;">
                            <option value="">-- Click Scan to populate --</option>
                        </select>
                    </div>
                    <fieldset style="margin-top: 15px;">
                        <legend>Captured Coordinates</legend>
                        <div class="row">
                            <label>X:</label> <input type="number" id="clickX" value="0" readonly>
                            <label>Y:</label> <input type="number" id="clickY" value="0" readonly>
                        </div>
                    </fieldset>
                    <button class="main-btn btn-record" id="recordBtn" onclick="toggleRecord()">🎥 Start Targeted Record</button>
                    <button class="main-btn btn-start" style="margin-top: 15px;" onclick="startTargetedClicker()">Start Backend Clicker</button>
                    <button class="main-btn btn-secondary" onclick="stopTargetedClicker()">Stop Clicker</button>
                </div>

                <div id="contentMacroMode" class="tab-content">
                    <fieldset>
                        <legend>Macro Controls</legend>
                        <button class="main-btn btn-record" id="macroRecordBtn" onclick="toggleMacroRecord()">🔴 Record Actions</button>
                        <button class="main-btn btn-start" id="macroPlayBtn" onclick="startMacroPlayback()">▶ Play Macro</button>
                        <button class="main-btn btn-secondary" onclick="stopMacro()">Stop Macro</button>
                    </fieldset>

                    <fieldset>
                        <legend>Macro Settings</legend>
                        <div class="row">
                            <label>Custom Speed Multiplier:</label>
                            <input type="number" id="macroSpeed" value="1.0" min="0.01" step="0.05" style="width: 140px;" onchange="updateMacroSettings()">
                        </div>
                        <div class="row radio-group" style="margin-top: 10px;">
                            <label><input type="radio" name="macroLoop" id="macroOnce" onchange="updateMacroSettings()"> Play Once</label>
                        </div>
                        <div class="row radio-group">
                            <label><input type="radio" name="macroLoop" id="macroInfinite" onchange="updateMacroSettings()"> Loop Until Stopped</label>
                        </div>
                        <div class="row">
                            <label><input type="checkbox" id="macroIncludeMove" onchange="updateMacroSettings()"> Record Mouse Movement</label>
                        </div>
                    </fieldset>
                </div>

                <div id="contentKeyboardMode" class="tab-content">
                    <fieldset>
                        <legend>🚀 Turbo Response (App Engine)</legend>
                        <div class="toggle-row">
                            <label><input type="checkbox" id="turboEnabled" onchange="updateKeyboardFilters()"> Enable Turbo Mode</label>
                        </div>
                        <div class="row">
                            <label>Hotkey Response Delay:</label>
                            <input type="number" id="turboRate" value="10" min="1" max="100" onchange="updateKeyboardFilters()"> <span>ms</span>
                        </div>
                    </fieldset>

                    <fieldset>
                        <legend>1. Bounce Keys (Filter)</legend>
                        <div class="toggle-row">
                            <label><input type="checkbox" id="bounceEnabled" onchange="updateKeyboardFilters()"> Enable Bounce Filter</label>
                        </div>
                        <div class="row">
                            <label>Ignore repeat within:</label>
                            <input type="number" id="bounceDelay" value="300" min="10" max="2000" onchange="updateKeyboardFilters()"> <span>ms</span>
                        </div>
                    </fieldset>

                    <fieldset>
                        <legend>2. Input Response Delay</legend>
                        <div class="toggle-row">
                            <label><input type="checkbox" id="inputDelayEnabled" onchange="updateKeyboardFilters()"> Enable Input Delay</label>
                        </div>
                        <div class="row">
                            <label>Delay Hotkey Execution:</label>
                            <input type="number" id="inputDelay" value="50" min="0" max="1000" onchange="updateKeyboardFilters()"> <span>ms</span>
                        </div>
                    </fieldset>

                    <fieldset>
                        <legend>🖥️ Global Windows Tweaks</legend>
                        <p class="info-text">These modify the Windows Registry to make your keyboard faster globally across ALL games/apps.</p>
                        <button class="main-btn btn-start" onclick="applyGlobalWindowsOpt()">🚀 Optimize Windows Keyboard</button>
                        <button class="main-btn btn-danger" onclick="resetGlobalWindowsOpt()">🔄 Reset to Windows Default</button>
                    </fieldset>
                </div>

                <div id="contentMouseOptMode" class="tab-content">
                    <fieldset>
                        <legend>🎯 Precision & Raw Input</legend>
                        <p class="info-text">Disable Windows mouse acceleration (Enhance Pointer Precision) for 1:1 raw input.</p>
                        <button class="main-btn btn-start" onclick="ipcRenderer.send('mouse-opt-acceleration', false)">Disable Acceleration (Raw Input)</button>
                        <button class="main-btn btn-secondary" onclick="ipcRenderer.send('mouse-opt-acceleration', true)">Enable Windows Acceleration</button>
                    </fieldset>

                    <fieldset>
                        <legend>⚡ Pointer Speed (Registry)</legend>
                        <div class="row">
                            <label>Speed Level (1-20):</label>
                            <input type="number" id="mouseSpeedInput" value="10" min="1" max="20">
                        </div>
                        <button class="main-btn btn-start" onclick="applyMouseSpeed()">Apply Custom Speed</button>
                    </fieldset>

                    <fieldset>
                        <legend>🛸 Low Latency Optimization</legend>
                        <p class="info-text">Optimizes USB pooling response filters and mouse device data queues in registry for decreased latency.</p>
                        <button class="main-btn btn-start" onclick="applyMouseLatencyOpt()">Optimize Mouse Response</button>
                        <button class="main-btn btn-danger" onclick="resetMouseLatencyOpt()">Reset to Windows Default</button>
                    </fieldset>
                </div>

                <div id="contentSystemBoostMode" class="tab-content">
                    <fieldset>
                        <legend>⚡ TinyClicker CPU Priority</legend>
                        <p class="info-text">Force Windows to prioritize this Clicker application to ensure flawless performance and zero lagging clicks under high system load.</p>
                        <button class="main-btn btn-start" onclick="ipcRenderer.send('sys-boost-own-priority', 'high')">Set Clicker Priority: HIGH</button>
                        <button class="main-btn btn-secondary" onclick="ipcRenderer.send('sys-boost-own-priority', 'normal')">Reset Clicker to Normal</button>
                    </fieldset>

                    <fieldset>
                        <legend>🎮 Game / Target App Booster</legend>
                        <p class="info-text">Scan for apps and games currently open on your desktop and elevate their CPU Priority to High for instant responsiveness.</p>
                        <button class="main-btn btn-secondary" onclick="refreshBoostApps()">🔄 Scan Open Apps & Games</button>
                        
                        <div class="row" style="margin-top: 10px;">
                            <label>Select Target Game:</label>
                            <select id="processDropdown" style="width: 220px;">
                                <option value="">-- Click Scan to populate --</option>
                            </select>
                        </div>
                        
                        <button class="main-btn btn-start" style="margin-top: 15px;" onclick="boostTargetProcess()">🚀 Boost Target Process (HIGH CPU)</button>
                    </fieldset>
                </div>
            </div>

            <div class="main-content">
                <div id="intervalContainer">
                    <fieldset>
                        <legend>Autoclicker Interval</legend>
                        <div class="time-inputs">
                            <input type="number" id="hrs" value="0" min="0" onchange="updateClickerSettings()"> <span>hours</span>
                            <input type="number" id="mins" value="0" min="0" onchange="updateClickerSettings()"> <span>mins</span>
                            <input type="number" id="secs" value="0" min="0" onchange="updateClickerSettings()"> <span>secs</span>
                            <input type="number" id="ms" value="100" min="0" onchange="updateClickerSettings()"> <span>milliseconds</span>
                        </div>
                        <div class="row" style="margin-top: 15px;">
                            <label><input type="checkbox" id="useRandomOffset" onchange="updateClickerSettings()"> Random offset +/-</label>
                            <input type="number" id="randomOffsetMs" value="40" min="0" onchange="updateClickerSettings()"> <span>milliseconds</span>
                        </div>
                    </fieldset>
                </div>
                
                <fieldset>
                    <legend>Custom Global Hotkeys</legend>
                    <div class="row">
                        <label>Start Clicker/Play Macro:</label> 
                        <input type="text" id="hkStart" class="hotkey-input" value="F8" readonly onclick="captureHotkey('start')">
                    </div>
                    <div class="row">
                        <label>Stop Everything:</label> 
                        <input type="text" id="hkStop" class="hotkey-input" value="F6" readonly onclick="captureHotkey('stop')">
                    </div>
                    <div class="row">
                        <label>Toggle Macro Record:</label> 
                        <input type="text" id="hkMacro" class="hotkey-input" value="F7" readonly onclick="captureHotkey('macro')">
                    </div>
                    <small style="color: #ff0055; display:block; margin-top:5px;">💡 Click a field and press any key to change hotkey instantly.</small>
                </fieldset>

                <fieldset>
                    <legend>Activity Log</legend>
                    <div class="status-log" id="logBox">Ready... Select your preferred mode and press your start hotkey!</div>
                </fieldset>
            </div>
        </div>

        <script>
            const { ipcRenderer } = require('electron');
            let isUiRecording = false;
            let isMacroRecording = false;
            let activeHotkeyCaptureField = null;
            let lastKeyTimes = {}; 

            // Liste over systemprocesser vi IKKE vil have vist (Blacklist)
            const systemBlacklist = [
                'ctfmon.exe', 'svchost.exe', 'explorer.exe', 'conhost.exe', 'cmd.exe', 
                'taskhostw.exe', 'runtimebroker.exe', 'searchhost.exe', 'startmenuexperiencehost.exe',
                'applicationframehost.exe', 'shellexperiencehost.exe', 'sihost.exe', 'lsass.exe',
                'services.exe', 'csrss.exe', 'winlogon.exe', 'smss.exe', 'wininit.exe', 'spoolsv.exe',
                'dasHost.exe', 'dllhost.exe', 'fontdrvhost.exe', 'memory compression', 'nvcontainer.exe',
                'nvsphelper64.exe', 'wlanext.exe', 'smartscreen.exe', 'msedge.exe', 'chrome.exe'
            ];

            ipcRenderer.send('request-ui-init');

            ipcRenderer.on('init-ui-elements', (event, settings) => {
                document.getElementById('hkStart').value = settings.hotkeys.startClick;
                document.getElementById('hkStop').value = settings.hotkeys.stopAll;
                document.getElementById('hkMacro').value = settings.hotkeys.macroRecord;
                document.getElementById('turboEnabled').checked = settings.keyboardOpt.turboEnabled;
                document.getElementById('turboRate').value = settings.keyboardOpt.turboRate;
                document.getElementById('bounceEnabled').checked = settings.keyboardOpt.bounceEnabled;
                document.getElementById('bounceDelay').value = settings.keyboardOpt.bounceDelay;
                document.getElementById('inputDelayEnabled').checked = settings.keyboardOpt.inputDelayEnabled;
                document.getElementById('inputDelay').value = settings.keyboardOpt.inputDelay;
                document.getElementById('normMouseBtn').value = settings.clickerDefaults.mouseBtn;
                document.getElementById('normClickType').value = settings.clickerDefaults.clickType;
                document.getElementById('repUntilStoppedRadio').checked = settings.clickerDefaults.repeatUntilStopped;
                document.getElementById('repTimesRadio').checked = !settings.clickerDefaults.repeatUntilStopped;
                document.getElementById('normRepTimes').value = settings.clickerDefaults.repeatTimes;
                document.getElementById('posCurrentRadio').checked = settings.clickerDefaults.currentLocation;
                document.getElementById('posPickRadio').checked = !settings.clickerDefaults.currentLocation;
                document.getElementById('normX').value = settings.clickerDefaults.x;
                document.getElementById('normY').value = settings.clickerDefaults.y;
                document.getElementById('hrs').value = settings.clickerDefaults.hours;
                document.getElementById('mins').value = settings.clickerDefaults.minutes;
                document.getElementById('secs').value = settings.clickerDefaults.seconds;
                document.getElementById('ms').value = settings.clickerDefaults.milliseconds;
                document.getElementById('useRandomOffset').checked = settings.clickerDefaults.useOffset;
                document.getElementById('randomOffsetMs').value = settings.clickerDefaults.offsetMax;

                document.getElementById('macroSpeed').value = settings.macroDefaults.speed;
                document.getElementById('macroInfinite').checked = settings.macroDefaults.loop;
                document.getElementById('macroOnce').checked = !settings.macroDefaults.loop;
                document.getElementById('macroIncludeMove').checked = settings.macroDefaults.includeMove;

                log("💾 Saved configurations successfully restored.");
            });

            function log(msg) {
                const box = document.getElementById('logBox');
                box.innerHTML += '<br>' + msg;
                box.scrollTop = box.scrollHeight;
            }

            function switchTab(mode) {
                document.getElementById('btnOldMode').classList.toggle('active', mode === 'old');
                document.getElementById('btnNewMode').classList.toggle('active', mode === 'new');
                document.getElementById('btnMacroMode').classList.toggle('active', mode === 'macro');
                document.getElementById('btnKeyboardMode').classList.toggle('active', mode === 'keyboard');
                document.getElementById('btnMouseOptMode').classList.toggle('active', mode === 'mouseopt');
                document.getElementById('btnSystemBoostMode').classList.toggle('active', mode === 'sysboost');
                document.getElementById('contentOldMode').classList.toggle('active', mode === 'old');
                document.getElementById('contentNewMode').classList.toggle('active', mode === 'new');
                document.getElementById('contentMacroMode').classList.toggle('active', mode === 'macro');
                document.getElementById('contentKeyboardMode').classList.toggle('active', mode === 'keyboard');
                document.getElementById('contentMouseOptMode').classList.toggle('active', mode === 'mouseopt');
                document.getElementById('contentSystemBoostMode').classList.toggle('active', mode === 'sysboost');

                if(mode === 'macro' || mode === 'keyboard' || mode === 'mouseopt' || mode === 'sysboost') {
                    document.getElementById('intervalContainer').style.display = 'none';
                } else {
                    document.getElementById('intervalContainer').style.display = 'block';
                }
            }

            // System Boost Handlers
            function setClickerPriority(level) { ipcRenderer.send('sys-boost-own-priority', level); }
            function refreshBoostApps() { ipcRenderer.send('get-boost-windows'); }
            
            function boostTargetProcess() {
                const val = document.getElementById('processDropdown').value;
                if(!val) return;
                ipcRenderer.send('sys-boost-target-priority', val);
            }

            ipcRenderer.on('reply-boost-windows', (event, windowList) => {
                const select = document.getElementById('processDropdown');
                select.innerHTML = '';
                
                // Filtrer systemprocesser fra listen 
                const filteredList = windowList.filter(win => !systemBlacklist.includes(win.processName.toLowerCase()));

                if(filteredList.length === 0) {
                    select.innerHTML = '<option value="">-- No open apps found --</option>';
                    return;
                }
                
                filteredList.forEach(win => {
                    const opt = document.createElement('option');
                    opt.value = win.processName;
                    let cleanName = win.processName.toLowerCase().replace('.exe', '');
                    cleanName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
                    opt.innerText = cleanName;
                    select.appendChild(opt);
                });
            });
            ipcRenderer.on('sys-boost-success', (event, msg) => { log(msg); });

            // Mouse optimization log handlers
            function toggleMouseAcceleration(state) { ipcRenderer.send('mouse-opt-acceleration', state); }
            function applyMouseSpeed() {
                const speed = parseInt(document.getElementById('mouseSpeedInput').value) || 10;
                ipcRenderer.send('mouse-opt-speed', speed);
            }
            function applyMouseLatencyOpt() { ipcRenderer.send('mouse-opt-latency-apply'); }
            function resetMouseLatencyOpt() { ipcRenderer.send('mouse-opt-latency-reset'); }

            ipcRenderer.on('mouse-accel-success', (event, msg) => { log(msg); });
            ipcRenderer.on('mouse-speed-success', (event, msg) => { log(msg); });
            ipcRenderer.on('mouse-latency-success', (event, msg) => { log(msg); });
            
            function updateKeyboardFilters() {
                const settings = {
                    turboEnabled: document.getElementById('turboEnabled').checked,
                    turboRate: parseInt(document.getElementById('turboRate').value) || 10,
                    bounceEnabled: document.getElementById('bounceEnabled').checked,
                    bounceDelay: parseInt(document.getElementById('bounceDelay').value) || 300,
                    inputDelayEnabled: document.getElementById('inputDelayEnabled').checked,
                    inputDelay: parseInt(document.getElementById('inputDelay').value) || 50
                };
                ipcRenderer.send('update-keyboard-opt', settings);
            }

            function updateClickerSettings() {
                const data = {
                    mouseBtn: document.getElementById('normMouseBtn').value,
                    clickType: document.getElementById('normClickType').value,
                    repeatUntilStopped: document.getElementById('repUntilStoppedRadio').checked,
                    repeatTimes: parseInt(document.getElementById('normRepTimes').value) || 1,
                    currentLocation: document.getElementById('posCurrentRadio').checked,
                    x: parseInt(document.getElementById('normX').value) || 0,
                    y: parseInt(document.getElementById('normY').value) || 0,
                    hours: parseInt(document.getElementById('hrs').value) || 0,
                    minutes: parseInt(document.getElementById('mins').value) || 0,
                    seconds: parseInt(document.getElementById('secs').value) || 0,
                    milliseconds: parseInt(document.getElementById('ms').value) || 0,
                    useOffset: document.getElementById('useRandomOffset').checked,
                    offsetMax: parseInt(document.getElementById('randomOffsetMs').value) || 0
                };
                ipcRenderer.send('update-clicker-settings', data);
            }

            function updateMacroSettings() {
                const data = {
                    speed: parseFloat(document.getElementById('macroSpeed').value) || 1.0,
                    loop: document.getElementById('macroInfinite').checked,
                    includeMove: document.getElementById('macroIncludeMove').checked
                };
                ipcRenderer.send('update-macro-settings', data);
            }

            function applyGlobalWindowsOpt() { ipcRenderer.send('apply-global-windows-opt'); }
            function resetGlobalWindowsOpt() { ipcRenderer.send('reset-global-windows-opt'); }

            ipcRenderer.on('global-opt-success', () => { log("✅ Global Windows Keyboard Optimization applied! Please restart your PC."); });
            ipcRenderer.on('global-reset-success', () => { log("🔄 Windows Keyboard settings reset to default! Please restart your PC."); });

            function refreshApps() { ipcRenderer.send('get-open-windows'); }
            
            ipcRenderer.on('reply-open-windows', (event, windowList) => {
                const select = document.getElementById('appTarget');
                select.innerHTML = '';
                
                // Filtrer systemprocesser fra listen under Targeted App Clicker 
                const filteredList = windowList.filter(win => !systemBlacklist.includes(win.processName.toLowerCase()));

                if(filteredList.length === 0) {
                    select.innerHTML = '<option value="">-- No open apps found --</option>';
                    return;
                }
                
                filteredList.forEach(win => {
                    const opt = document.createElement('option');
                    opt.value = win.processName + "|" + win.title;
                    let cleanName = win.processName.toLowerCase().replace('.exe', '');
                    cleanName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
                    opt.innerText = cleanName;
                    select.appendChild(opt);
                });
            });
            
            function captureHotkey(type) {
                activeHotkeyCaptureField = type;
                const fieldMap = { 'start': 'hkStart', 'stop': 'hkStop', 'macro': 'hkMacro' };
                document.getElementById(fieldMap[type]).value = "Press any key...";
            }

            window.addEventListener('keydown', (e) => {
                if (!activeHotkeyCaptureField) return;
                e.preventDefault();
                let keyName = e.key.toUpperCase();
                if (keyName === "CONTROL") keyName = "Ctrl";
                if (keyName === "ESCAPE") keyName = "Esc";
                
                const fieldMap = { 'start': 'hkStart', 'stop': 'hkStop', 'macro': 'hkMacro' };
                document.getElementById(fieldMap[activeHotkeyCaptureField]).value = keyName;
                ipcRenderer.send('update-hotkey-binding', { type: activeHotkeyCaptureField, key: keyName });
                log("🔄 Hotkey updated: " + activeHotkeyCaptureField + " -> " + keyName);
                activeHotkeyCaptureField = null;
            });
            
            function startNormalClicker() { ipcRenderer.send('action-start-normal-click'); }
            function stopNormalClicker() { ipcRenderer.send('action-stop-normal-click'); }

            function toggleRecord() {
                const btn = document.getElementById('recordBtn');
                if(!document.getElementById('appTarget').value) return;
                const targetData = document.getElementById('appTarget').value.split("|");
                const processName = targetData[0];
                if (!isUiRecording) {
                    isUiRecording = true;
                    btn.innerText = "🔴 Streaming Input... Click inside your target app";
                    btn.className = "main-btn btn-recording";
                    ipcRenderer.send('start-live-stream-hook', processName);
                } else {
                    stopRecordingUI();
                    ipcRenderer.send('stop-live-stream-hook');
                }
            }

            function stopRecordingUI() {
                isUiRecording = false;
                const btn = document.getElementById('recordBtn');
                btn.innerText = "🎥 Start Targeted Record";
                btn.className = "main-btn btn-record";
            }

            ipcRenderer.on('recorded-coord', (event, coords) => {
                stopRecordingUI();
                document.getElementById('clickX').value = coords.x;
                document.getElementById('clickY').value = coords.y;
                log("✅ Coordinates captured: X: " + coords.x + ", Y: " + coords.y);
            });

            function startTargetedClicker() {
                if(!document.getElementById('appTarget').value) return;
                const data = {
                    appTargetValue: document.getElementById('appTarget').value,
                    x: parseInt(document.getElementById('clickX').value),
                    y: parseInt(document.getElementById('clickY').value)
                };
                ipcRenderer.send('action-start-click', data);
            }

            function stopTargetedClicker() { ipcRenderer.send('action-stop-click'); stopRecordingUI(); }

            function toggleMacroRecord() {
                const btn = document.getElementById('macroRecordBtn');
                if (!isMacroRecording) {
                    isMacroRecording = true;
                    btn.innerText = "⏹ Stop Recording";
                    btn.className = "main-btn btn-recording";
                    log("🎬 Macro recording started...");
                    ipcRenderer.send('start-macro-record');
                } else {
                    isMacroRecording = false;
                    btn.innerText = "🔴 Record Actions";
                    btn.className = "main-btn btn-record";
                    log("💾 Macro saved!");
                    ipcRenderer.send('stop-macro-record');
                }
            }

            function startMacroPlayback() {
                log("▶ Playing back macro...");
                ipcRenderer.send('play-macro');
            }

            document.addEventListener('keydown', (e) => {
                if (activeHotkeyCaptureField) return;
                const now = Date.now();
                if (document.getElementById('bounceEnabled').checked && lastKeyTimes[e.key]) {
                    if (now - lastKeyTimes[e.key] < parseInt(document.getElementById('bounceDelay').value)) {
                        e.preventDefault();
                    }
                }
                lastKeyTimes[e.key] = now;
            });
            function stopMacro() { ipcRenderer.send('stop-macro-playback'); if (isMacroRecording) toggleMacroRecord(); }

            ipcRenderer.on('status-update', (event, msg) => { log(msg); });
            ipcRenderer.on('global-hotkey-trigger', (event, action) => {
                if (action === 'start') {
                    if (document.getElementById('contentOldMode').classList.contains('active')) startNormalClicker();
                    else if (document.getElementById('contentNewMode').classList.contains('active')) startTargetedClicker();
                    else if (document.getElementById('contentMacroMode').classList.contains('active')) startMacroPlayback();
                } else if (action === 'stop') {
                    stopNormalClicker();
                    stopTargetedClicker();
                    stopMacro();
                } else if (action === 'macro-toggle') {
                    toggleMacroRecord();
                }
            });
        </script>
    </body>
    </html>
`;
   
ipcMain.on('sys-boost-own-priority', (event, level) => {
    try {
        if (level === 'high') {
            process.setPriority(os.constants.priority.HIGH_PRIORITY);
            event.reply('sys-boost-success', "⚡ TinyClicker Pro CPU priority elevated to HIGH.");
        } else {
            process.setPriority(os.constants.priority.NORMAL_PRIORITY);
            event.reply('sys-boost-success', "🔄 TinyClicker Pro CPU priority reset to NORMAL.");
        }
    } catch (err) {
        event.reply('sys-boost-success', "❌ Failed to change priority. Run as Admin.");
    }
});

// SCANNER KUN ÅBNE APPS OG SPIL PÅ SKRIVEBORDET
ipcMain.on('get-boost-windows', (event) => {
    // Filtrerer efter processer der er 'RUNNING' og har en aktiv vinduestitel (WINDOWTITLE ne n/a)
    exec('tasklist /FI "STATUS eq RUNNING" /FI "WINDOWTITLE ne n/a" /FO CSV /NH', (err, stdout) => {
        if (err) return;
        const lines = stdout.toString().split('\r\n');
        const processList = [];
        const seen = new Set();
        
        lines.forEach(line => {
            const parts = line.split(',');
            if (parts.length > 0 && parts[0]) {
                const pName = parts[0].replace(/"/g, '').trim();
                
                // Sorterer explorer.exe (selve Windows) og dubletter fra, så listen kun indeholder dine spil/apps
                if (pName && pName.endsWith('.exe') && !seen.has(pName) && pName !== 'explorer.exe') {
                    seen.add(pName);
                    processList.push({ processName: pName });
                }
            }
        });
        
        // Sorterer listen alfabetisk A-Z
        processList.sort((a, b) => a.processName.localeCompare(b.processName));
        event.reply('reply-boost-windows', processList);
    });
});

// Boost det valgte spil fra menuen til Høj prioritet
ipcMain.on('sys-boost-target-priority', (event, processName) => {
    // Forsøg først med wmic tool (hurtigst)
    exec(`wmic process where name="${processName}" CALL setpriority 128`, (err, stdout) => {
        if (err || stdout.includes("ReturnValue = 0") === false) {
            // Backup løsning via PowerShell hvis Windows begrænser WMIC
            exec(`powershell -Command "Get-Process -Name '${processName.replace('.exe', '')}' -ErrorAction SilentlyContinue | ForEach-Object { $_.PriorityClass = 'High' }"`, (psErr) => {
                if (psErr) {
                    event.reply('sys-boost-success', `❌ Failed to boost ${processName}. Try running as Administrator.`);
                } else {
                    event.reply('sys-boost-success', `🚀 Target Engine Boosted: ${processName} is now running on HIGH CPU priority!`);
                }
            });
        } else {
            event.reply('sys-boost-success', `🚀 Target Engine Boosted: ${processName} is now running on HIGH CPU priority!`);
        }
    });
});


// ==========================================
// 3. MOUSE OPTIMIZATION REGISTRY BACKEND
// ==========================================
ipcMain.on('mouse-opt-acceleration', (event, enable) => {
    const value = enable ? "1" : "0";
    
    // Ændrer MouseSpeed direkte i registreringsdatabasen i Windows
    exec(`reg add "HKCU\\Control Panel\\Mouse" /v MouseSpeed /t REG_SZ /d ${value} /f`, (err) => {
        if (err) {
            event.reply('mouse-accel-success', "❌ Failed to update Mouse Acceleration.");
        } else {
            event.reply('mouse-accel-success', `🎯 Mouse Acceleration set to: ${enable ? 'ENABLED' : 'DISABLED (Raw Input)'}. Restart PC.`);
        }
    });
});




// --- MOUSE OPTIMIZATION REGISTRY BACKEND ---
ipcMain.on('mouse-opt-acceleration', (event, enable) => {
    // Windows Registry locations for mouse precision tweaks
    const value = enable ? "1" : "0";
    // exec command to change Enhance Pointer Precision directly
    const { exec } = require('child_process');
    exec(`reg add "HKCU\\Control Panel\\Mouse" /v MouseSpeed /t REG_SZ /d ${value} /f`, (err) => {
        if (err) {
            event.reply('mouse-accel-success', "❌ Failed to update Mouse Acceleration.");
        } else {
            event.reply('mouse-accel-success', `🎯 Mouse Acceleration set to: ${enable ? 'ENABLED' : 'DISABLED (Raw Input)'}. Restart PC.`);
        }
    });
});

ipcMain.on('mouse-opt-speed', (event, speed) => {
    const { exec } = require('child_process');
    // Speed maps between 1 and 20 inside Windows core system
    exec(`reg add "HKCU\\Control Panel\\Mouse" /v MouseThreshold1 /t REG_SZ /d 0 /f && reg add "HKCU\\Control Panel\\Mouse" /v MouseSensitivity /t REG_SZ /d ${speed} /f`, (err) => {
        if (err) {
            event.reply('mouse-speed-success', "❌ Failed to change Pointer Speed.");
        } else {
            event.reply('mouse-speed-success', `⚡ Pointer Speed globally updated to level ${speed}!`);
        }
    });
});

ipcMain.on('mouse-opt-latency-apply', (event) => {
    const { exec } = require('child_process');
    // Tweaking system mouse response queue limits for ultra-low latency responsiveness
    exec(`reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\mouclass\\Parameters" /v MouseDataQueueSize /t REG_DWORD /d 20 /f`, (err) => {
        if (err) {
            event.reply('mouse-latency-success', "❌ Admin rights required or error setting queue size.");
        } else {
            event.reply('mouse-latency-success', "🛸 Low Latency Optimization injected successfully! Please reboot system.");
        }
    });
});

ipcMain.on('mouse-opt-latency-reset', (event) => {
    const { exec } = require('child_process');
    exec(`reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\mouclass\\Parameters" /v MouseDataQueueSize /t REG_DWORD /d 100 /f`, (err) => {
        if (err) {
            event.reply('mouse-latency-success', "❌ Failed to restore system defaults.");
        } else {
            event.reply('mouse-latency-success', "🔄 Mouse performance engine restored to Windows default values.");
        }
    });
});



ipcMain.on('request-ui-init', (event) => {
    event.reply('init-ui-elements', appSettings);
});

ipcMain.on('update-hotkey-binding', (event, data) => {
    if (data.type === 'start') appSettings.hotkeys.startClick = data.key;
    if (data.type === 'stop') appSettings.hotkeys.stopAll = data.key;
    if (data.type === 'macro') appSettings.hotkeys.macroRecord = data.key;
    saveSettings();
    registerGlobalHotkeys();
});

ipcMain.on('update-keyboard-opt', (event, settings) => {
    appSettings.keyboardOpt = settings;
    saveSettings();
});

ipcMain.on('update-clicker-settings', (event, clickerData) => {
    appSettings.clickerDefaults = clickerData;
    saveSettings();
});

ipcMain.on('update-macro-settings', (event, macroData) => {
    appSettings.macroDefaults = macroData;
    saveSettings();
});

// Windows Global Keyboard Acceleration Optimization Setup
ipcMain.on('apply-global-windows-opt', (event) => {
    const cmd = `powershell -NoProfile -Command "Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name 'KeyboardDelay' -Value 0; Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name 'KeyboardSpeed' -Value 31"`;
    exec(cmd, (error, stdout, stderr) => {
        if (!error) {
            if (mainWindow) mainWindow.webContents.send('global-opt-success');
        } else {
            if (mainWindow) mainWindow.webContents.send('status-update', "❌ Error optimizing Windows: " + error.message);
        }
    });
});

// Windows Global Reset Setup (Restores Stock Default values)
ipcMain.on('reset-global-windows-opt', (event) => {
    const cmd = `powershell -NoProfile -Command "Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name 'KeyboardDelay' -Value 1; Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name 'KeyboardSpeed' -Value 31"`;
    exec(cmd, (error, stdout, stderr) => {
        if (!error) {
            if (mainWindow) mainWindow.webContents.send('global-reset-success');
        } else {
            if (mainWindow) mainWindow.webContents.send('status-update', "❌ Error resetting Windows defaults: " + error.message);
        }
    });
});

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
});

// --- NORMAL AUTOCLICKER MOTOR ---
ipcMain.on('action-start-normal-click', (event) => {
    if (normalClickInterval) clearInterval(normalClickInterval);
    let clickCount = 0;
    if (mainWindow) mainWindow.webContents.send('status-update', `🚀 Universal Clicker Started!`);

    const data = appSettings.clickerDefaults;
    let baseFlagsDown = MOUSEEVENTF_LEFTDOWN;
    let baseFlagsUp = MOUSEEVENTF_LEFTUP;
    if (data.mouseBtn === 'right') { baseFlagsDown = MOUSEEVENTF_RIGHTDOWN; baseFlagsUp = MOUSEEVENTF_RIGHTUP; }
    if (data.mouseBtn === 'middle') { baseFlagsDown = MOUSEEVENTF_MIDDLEDOWN; baseFlagsUp = MOUSEEVENTF_MIDDLEUP; }

    function runNormalLoop() {
        let currentInterval = (data.hours * 3600000) + (data.minutes * 60000) + (data.seconds * 1000) + data.milliseconds;
        if (data.useOffset && data.offsetMax > 0) {
            const offset = Math.floor(Math.random() * (data.offsetMax * 2 + 1)) - data.offsetMax;
            currentInterval += offset;
        }
        if (currentInterval < 1) currentInterval = 1;

        normalClickInterval = setTimeout(() => {
            if (!data.currentLocation) SetCursorPos(data.x, data.y);
            mouse_event(baseFlagsDown, 0, 0, 0, 0);
            mouse_event(baseFlagsUp, 0, 0, 0, 0);

            if (data.clickType === 'double') {
                setTimeout(() => {
                    mouse_event(baseFlagsDown, 0, 0, 0, 0);
                    mouse_event(baseFlagsUp, 0, 0, 0, 0);
                }, 10);
            }
            clickCount++;
            if (!data.repeatUntilStopped && clickCount >= data.repeatTimes) {
                if (mainWindow) mainWindow.webContents.send('status-update', `✅ Completed target repetitions (${data.repeatTimes}). Stopped.`);
                normalClickInterval = null;
            } else {
                runNormalLoop();
            }
        }, currentInterval);
    }
    runNormalLoop();
});

ipcMain.on('action-stop-normal-click', () => {
    if (normalClickInterval) {
        clearTimeout(normalClickInterval);
        normalClickInterval = null;
        if (mainWindow) mainWindow.webContents.send('status-update', "⏸ Universal Clicker stopped.");
    }
});

// --- WINDOW SCANNER ENGINE ---
ipcMain.on('get-open-windows', (event) => {
    const cmd = `powershell -NoProfile -Command "Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object ProcessName, MainWindowTitle | ConvertTo-Json"`;
    exec(cmd, (error, stdout, stderr) => {
        let list = [];
        if (!error && stdout) {
            try {
                const data = JSON.parse(stdout);
                const rawList = Array.isArray(data) ? data : [data];
                rawList.forEach(proc => {
                    if (proc && proc.MainWindowTitle && proc.MainWindowTitle !== "TinyClicker Pro") {
                        list.push({ processName: proc.ProcessName.trim(), title: proc.MainWindowTitle.trim() });
                    }
                });
            } catch (e) {}
        }
        event.reply('reply-open-windows', list);
    });
});

// --- LIVE TARGET STREAM INTERCEPTOR ---
ipcMain.on('start-live-stream-hook', (event, processName) => {
    if (liveRecordProcess) { liveRecordProcess.kill(); liveRecordProcess = null; }
    const uniqueId = Date.now();
    const className = `NativeWin_${uniqueId}`;

    const dynamicStreamScript = `
    Add-Type -AssemblyName System.Windows.Forms;
    Add-Type -AssemblyName System.Drawing;
    $sig = '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr hWnd, out int lpdwProcessId); [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref System.Drawing.Point lpPoint);';
    Add-Type -MemberDefinition $sig -Name "${className}" -Namespace "WinInterop" -ReferencedAssemblies "System.Drawing", "System.Windows.Forms";
    $targetProc = "${processName}";
    while ($true) {
        if ([System.Windows.Forms.Control]::MouseButtons -eq 'Left') {
            $handle = [WinInterop.${className}]::GetForegroundWindow();
            $procId = 0;
            [void][WinInterop.${className}]::GetWindowThreadProcessId($handle, [ref]$procId);
            $pName = (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName;
            if ($pName -eq $targetProc) {
                $pos = [System.Windows.Forms.Cursor]::Position;
                $pt = New-Object System.Drawing.Point($pos.X, $pos.Y);
                [void][WinInterop.${className}]::ScreenToClient($handle, [ref]$pt);
                [Console]::Out.WriteLine("TARGET_HIT:$($pt.X):$($pt.Y)");
                break;
            }
        }
        Start-Sleep -Milliseconds 40;
    }
    `;

    liveRecordProcess = spawn('powershell.exe', ['-NoProfile', '-Command', dynamicStreamScript]);
    liveRecordProcess.stdout.on('data', (data) => {
        const messageString = data.toString().trim();
        if (messageString.includes("TARGET_HIT:")) {
            const hitLine = messageString.split('\n').find(line => line.includes("TARGET_HIT:"));
            if (hitLine) {
                const elements = hitLine.split("TARGET_HIT:")[1].trim().split(":");
                const coordinates = { x: parseInt(elements[0], 10), y: parseInt(elements[1], 10) };
                if (mainWindow) mainWindow.webContents.send('recorded-coord', coordinates);
            }
            if (liveRecordProcess) { liveRecordProcess.kill(); liveRecordProcess = null; }
        }
    });
});

ipcMain.on('stop-live-stream-hook', () => {
    if (liveRecordProcess) { liveRecordProcess.kill(); liveRecordProcess = null; }
});

// --- TARGETED APP CLICK-MOTOR ENGINE ---
ipcMain.on('action-start-click', (event, data) => {
    if (clickInterval) { clearInterval(clickInterval); clickInterval = null; }
    const targetData = data.appTargetValue.split("|");
    const processName = targetData[0];

    const findHandleCmd = `powershell -NoProfile -Command "(Get-Process -Name '${processName}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle"`;
    
    exec(findHandleCmd, (err, stdout) => {
        if (err || !stdout.trim() || stdout.trim() == "0") return;

        const hWnd = parseInt(stdout.trim(), 10);
        const lParam = (data.y << 16) | (data.x & 0xFFFF);
        const clickerData = appSettings.clickerDefaults;
        
        function runTargetedLoop() {
            let intervalMs = (clickerData.hours * 3600000) + (clickerData.minutes * 60000) + (clickerData.seconds * 1000) + clickerData.milliseconds;
            if (clickerData.useOffset && clickerData.offsetMax > 0) {
                const offset = Math.floor(Math.random() * (clickerData.offsetMax * 2 + 1)) - clickerData.offsetMax;
                intervalMs += offset;
            }
            if (intervalMs < 1) intervalMs = 1;

            clickInterval = setTimeout(() => {
                PostMessageA(hWnd, WM_LBUTTONDOWN, 1, lParam);
                PostMessageA(hWnd, WM_LBUTTONUP, 0, lParam);
                runTargetedLoop(); 
            }, intervalMs);
        }
        runTargetedLoop();
    });
});

ipcMain.on('action-stop-click', () => {
    if (clickInterval) { clearTimeout(clickInterval); clickInterval = null; }
});

// --- FULL MACRO ENGINE ---
const keybd_event = user32.func('void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, ulong dwExtraInfo)');

ipcMain.on('start-macro-record', (event) => {
    macroEvents = [];
    const options = appSettings.macroDefaults;
    const macroScript = `
    Add-Type -AssemblyName System.Windows.Forms;
    $startTime = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();
    $sig = '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);';
    Add-Type -MemberDefinition $sig -Name "Win32" -Namespace "MacroTracker";
    $lastX = 0; $lastY = 0;

    while ($true) {
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $startTime;
        if ([MacroTracker.Win32]::GetAsyncKeyState(0x01) -band 0x8000) {
            $pos = [System.Windows.Forms.Cursor]::Position;
            [Console]::Out.WriteLine("MOUSE_CLICK:LEFT:$($pos.X):$($pos.Y):$now");
            while([MacroTracker.Win32]::GetAsyncKeyState(0x01) -band 0x8000) { Start-Sleep -Milliseconds 10 }
        }
        if ([MacroTracker.Win32]::GetAsyncKeyState(0x02) -band 0x8000) {
            $pos = [System.Windows.Forms.Cursor]::Position;
            [Console]::Out.WriteLine("MOUSE_CLICK:RIGHT:$($pos.X):$($pos.Y):$now");
            while([MacroTracker.Win32]::GetAsyncKeyState(0x02) -band 0x8000) { Start-Sleep -Milliseconds 10 }
        }
        for ($k = 8; $k -le 190; $k++) {
            if ($k -eq 0x01 -or $k -eq 0x02 -or $k -eq 117) { continue; }
            if ([MacroTracker.Win32]::GetAsyncKeyState($k) -band 0x8000) {
                [Console]::Out.WriteLine("KEY_PRESS:$k:$now");
                while([MacroTracker.Win32]::GetAsyncKeyState($k) -band 0x8000) { Start-Sleep -Milliseconds 10 }
            }
        }
        if ("${options.includeMove}" -eq "True") {
            $pos = [System.Windows.Forms.Cursor]::Position;
            if ($pos.X -ne $lastX -or $pos.Y -ne $lastY) {
                [Console]::Out.WriteLine("MOUSE_MOVE:$($pos.X):$($pos.Y):$now");
                $lastX = $pos.X; $lastY = $pos.Y;
            }
        }
        Start-Sleep -Milliseconds 15;
    }
    `;

    macroProcess = spawn('powershell.exe', ['-NoProfile', '-Command', macroScript]);
    macroProcess.stdout.on('data', (data) => {
        const lines = data.toString().trim().split('\n');
        lines.forEach(line => {
            const parts = line.trim().split(':');
            if (parts[0] === "MOUSE_CLICK") macroEvents.push({ type: 'click', btn: parts[1], x: parseInt(parts[2]), y: parseInt(parts[3]), time: parseInt(parts[4]) });
            else if (parts[0] === "KEY_PRESS") macroEvents.push({ type: 'key', code: parseInt(parts[1]), time: parseInt(parts[2]) });
            else if (parts[0] === "MOUSE_MOVE") macroEvents.push({ type: 'move', x: parseInt(parts[1]), y: parseInt(parts[2]), time: parseInt(parts[3]) });
        });
    });
});

ipcMain.on('stop-macro-record', () => { if (macroProcess) { macroProcess.kill(); macroProcess = null; } });

ipcMain.on('play-macro', (event) => {
    if (macroEvents.length === 0 || isPlayingMacro) return;
    isPlayingMacro = true;
    const config = appSettings.macroDefaults;

    function executeMacro() {
        if (!isPlayingMacro) return;
        let index = 0;
        
        function playNextEvent() {
            if (!isPlayingMacro || index >= macroEvents.length) {
                if (config.loop && isPlayingMacro) { executeMacro(); } 
                else { isPlayingMacro = false; if (mainWindow) mainWindow.webContents.send('status-update', "✅ Macro playback finished."); }
                return;
            }

            const current = macroEvents[index];
            const next = macroEvents[index + 1];
            let rawDelay = next ? (next.time - current.time) : 50;
            let delay = rawDelay / config.speed;

            if (current.type === 'move') SetCursorPos(current.x, current.y);
            else if (current.type === 'click') {
                SetCursorPos(current.x, current.y);
                let down = MOUSEEVENTF_LEFTDOWN, up = MOUSEEVENTF_LEFTUP;
                if (current.btn === 'RIGHT') { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
                mouse_event(down, 0, 0, 0, 0); mouse_event(up, 0, 0, 0, 0);
            } else if (current.type === 'key') {
                keybd_event(current.code, 0, 0, 0);
                setTimeout(() => { keybd_event(current.code, 0, KEYEVENTF_KEYUP, 0); }, 20);
            }
            index++;
            setTimeout(playNextEvent, delay < 0 ? 0 : delay);
        }
        playNextEvent();
    }
    executeMacro();
});

ipcMain.on('stop-macro-playback', () => { isPlayingMacro = false; });

// IPC Lytter som modtager loginforsøg fra login-vinduet
ipcMain.on('verify-password', async (event, inputPassword) => {
    try {
        const cleanedKey = inputPassword.trim().toUpperCase();

        // 1. Søg efter koden i databasen
        const { data, error } = await supabase
            .from('licenses')
            .select('*')
            .eq('password', cleanedKey)
            .single();

        if (error || !data) {
            return event.reply('verify-result', { success: false, reason: "Invalid license key!" });
        }

        // 2. Tjek om koden er udløbet (hvis den ikke er Lifetime)
        if (data.expires_at) {
            const expireTime = new Date(data.expires_at).getTime();
            const currentTime = Date.now();

            if (currentTime > expireTime) {
                return event.reply('verify-result', { success: false, reason: "This key has expired!" });
            }
        }

        // 3. Hvis vi når hertil, er koden gyldig! Send besked til login-skærmen
        event.reply('verify-result', { success: true });

        // 4. GEM NØGLEN I SETTINGS.JSON SÅ DEN HUSKES
        try {
            let currentSettings = {};
            if (fs.existsSync(settingsPath)) {
                currentSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
            }
            currentSettings.licenseKey = cleanedKey; // Gemmer nøglen i objektet
            fs.writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 4));
            console.log("Licensnøgle gemt i settings.json");
        } catch (e) {
            console.error("Kunne ikke gemme nøglen til fil:", e);
        }

        // 5. AUTOMATISK UDLØBS-KICKOUT (Hvis koden udløber mens appen kører)
        if (data.expires_at) {
            const timeLeft = new Date(data.expires_at).getTime() - Date.now();
            if (timeLeft > 0) {
                setTimeout(() => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.close();
                        mainWindow = null;
                    }
                    createLoadingWindow(); 
                }, timeLeft);
            }
        }

        // 6. LUK LOGIN OG VIS HOVEDVINDUET EFTER 2 SEKUNDER
        setTimeout(() => {
            if (loadingWindow && !loadingWindow.isDestroyed()) {
                loadingWindow.close(); 
                loadingWindow = null;
            }
            
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show(); // 🔑 Tvinger hovedvinduet til at blive synligt!
                mainWindow.focus();
            }
        }, 2000);

    } catch (err) {
        console.error("Fejl i verify-password:", err);
        event.reply('verify-result', { success: false, reason: "Database error occurred." });
    }
});