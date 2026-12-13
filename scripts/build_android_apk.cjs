const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(PROJECT_ROOT, 'build_android');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'dist-apk');
const IS_WIN = process.platform === 'win32';
const userHome = process.env.USERPROFILE || process.env.HOME || 'C:\\Users\\Default';
const SDK_DIR = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(userHome, 'tools', 'android-sdk');

// Pick a build-tools / platform folder: env override, else 34, else the newest installed.
function pickSdkDir(parent, preferred, envName) {
  if (process.env[envName]) return path.join(parent, process.env[envName]);
  if (fs.existsSync(path.join(parent, preferred))) return path.join(parent, preferred);
  const found = fs.existsSync(parent)
    ? fs.readdirSync(parent).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse()
    : [];
  if (!found.length) throw new Error(`No Android SDK folder found in ${parent}. Set ANDROID_HOME.`);
  return path.join(parent, found[0]);
}
const BUILD_TOOLS = pickSdkDir(path.join(SDK_DIR, 'build-tools'), '34.0.0', 'ANDROID_BUILD_TOOLS_VERSION');
const ANDROID_JAR = path.join(pickSdkDir(path.join(SDK_DIR, 'platforms'), 'android-34', 'ANDROID_PLATFORM'), 'android.jar');
const JAVA_HOME = process.env.JAVA_HOME || (IS_WIN ? 'C:\\Program Files\\Microsoft\\jdk-17.0.20.101-hotspot' : '');
const JAVA_BIN = JAVA_HOME ? path.join(JAVA_HOME, 'bin') : '';
const javaEnv = JAVA_HOME ? { ...process.env, JAVA_HOME } : process.env;

const exe = (dir, name) => path.join(dir, IS_WIN ? `${name}.exe` : name);
const bat = (dir, name) => path.join(dir, IS_WIN ? `${name}.bat` : name);
const jdkTool = (name) => (JAVA_BIN ? exe(JAVA_BIN, name) : name);

const aapt2 = exe(BUILD_TOOLS, 'aapt2');
const d8 = bat(BUILD_TOOLS, 'd8');
const zipalign = exe(BUILD_TOOLS, 'zipalign');
const apksigner = bat(BUILD_TOOLS, 'apksigner');
const javac = jdkTool('javac');
const jar = jdkTool('jar');
const keytool = jdkTool('keytool');

// Version: APP_VERSION (CI sets it from the release tag) or package.json; versionCode must grow
// for Android to accept an update, so CI passes ANDROID_VERSION_CODE (the run number).
const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
const VERSION_NAME = (process.env.APP_VERSION || pkg.version).replace(/^v/, '');
const VERSION_CODE = parseInt(process.env.ANDROID_VERSION_CODE || '1', 10);

// Signing: a stable release key keeps updates installable over older versions.
// Set ANDROID_KEYSTORE_PATH + ANDROID_KEYSTORE_PASSWORD (+ ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD).
// Without them, the local debug keystore is used (created if missing).
let KEYSTORE = process.env.ANDROID_KEYSTORE_PATH;
let KS_PASS = process.env.ANDROID_KEYSTORE_PASSWORD;
let KEY_ALIAS = process.env.ANDROID_KEY_ALIAS;
let KEY_PASS = process.env.ANDROID_KEY_PASSWORD || KS_PASS;
if (!KEYSTORE) {
  KEYSTORE = path.join(userHome, '.android', 'debug.keystore');
  KS_PASS = 'android';
  KEY_PASS = 'android';
  KEY_ALIAS = 'androiddebugkey';
  if (!fs.existsSync(KEYSTORE)) {
    console.warn('No signing key configured: creating a debug keystore. Updates signed with a different key will not install over this build.');
    fs.mkdirSync(path.dirname(KEYSTORE), { recursive: true });
    execFileSync(keytool, ['-genkeypair', '-v', '-keystore', KEYSTORE, '-storepass', 'android', '-keypass', 'android',
      '-alias', 'androiddebugkey', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
      '-dname', 'CN=Android Debug,O=Android,C=US'], { stdio: 'inherit', env: javaEnv });
  }
}
KEY_ALIAS = KEY_ALIAS || 'lazyterminal';

console.log('=== Building Real Installable Android APK (Universal Compatibility) ===');

// 1. Prepare directory structure
if (fs.existsSync(BUILD_DIR)) {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
}
fs.mkdirSync(path.join(BUILD_DIR, 'res', 'drawable'), { recursive: true });
fs.mkdirSync(path.join(BUILD_DIR, 'res', 'values'), { recursive: true });
fs.mkdirSync(path.join(BUILD_DIR, 'src', 'com', 'lazyterm', 'app'), { recursive: true });
fs.mkdirSync(path.join(BUILD_DIR, 'bin', 'classes'), { recursive: true });
fs.mkdirSync(path.join(BUILD_DIR, 'bin', 'dex'), { recursive: true });
fs.mkdirSync(path.join(BUILD_DIR, 'assets', 'www'), { recursive: true });

// 2. App icon (committed PNG, generated from icon.jpeg)
console.log('1. Preparing icon asset...');
fs.copyFileSync(path.join(PROJECT_ROOT, 'installer', 'android', 'icon.png'), path.join(BUILD_DIR, 'res', 'drawable', 'icon.png'));

// 3. Write strings.xml
fs.writeFileSync(path.join(BUILD_DIR, 'res', 'values', 'strings.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Lazy Terminal</string>
</resources>
`);

// 4. Write AndroidManifest.xml (API 21+ for universal device support, clean theme)
const manifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.lazyterm.app"
    android:versionCode="${VERSION_CODE}"
    android:versionName="${VERSION_NAME}">

    <uses-sdk android:minSdkVersion="21" android:targetSdkVersion="34" />
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <!-- Camera: only for scanning the pairing QR code shown on the PC. Asked for at that moment. -->
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera.any" android:required="false" />

    <application
        android:label="@string/app_name"
        android:icon="@drawable/icon"
        android:allowBackup="true"
        android:supportsRtl="true"
        android:hardwareAccelerated="true"
        android:usesCleartextTraffic="true"
        android:theme="@android:style/Theme.Black.NoTitleBar">
        <activity
            android:name="com.lazyterm.app.MainActivity"
            android:exported="true"
            android:launchMode="singleTask"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <!-- Pairing QR scanned with the phone's own camera app opens lazyterminal://pair?... here. -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="lazyterminal" android:host="pair" />
            </intent-filter>
        </activity>
    </application>
</manifest>`;
fs.writeFileSync(path.join(BUILD_DIR, 'AndroidManifest.xml'), manifest);

// 5. Write MainActivity.java
const mainActivityJava = `package com.lazyterm.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.content.ClipData;
import android.content.ActivityNotFoundException;
import java.net.URLEncoder;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ConsoleMessage;
import android.graphics.Color;
import android.view.KeyEvent;
import android.view.Window;
import android.view.WindowManager;

public class MainActivity extends Activity {
    private static final int CAMERA_REQUEST = 4201;
    private WebView webView;
    private PermissionRequest pendingCameraRequest;
    private static final int FILE_REQUEST = 4202;
    private ValueCallback<Uri[]> pendingFileCallback;

    /** Only lazyterminal://pair links are passed to the app; the web code validates them again. */
    private static String pairUriFrom(Intent intent) {
        if (intent == null) return null;
        Uri data = intent.getData();
        if (data == null || !"lazyterminal".equals(data.getScheme()) || !"pair".equals(data.getHost())) return null;
        String text = data.toString();
        return text.length() > 512 ? null : text;
    }

    private boolean hasCameraPermission() {
        return Build.VERSION.SDK_INT < 23
            || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private void grantCamera(PermissionRequest request) {
        for (String res : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                request.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                return;
            }
        }
        request.deny();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != CAMERA_REQUEST || pendingCameraRequest == null) return;
        PermissionRequest request = pendingCameraRequest;
        pendingCameraRequest = null;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            grantCamera(request);
        } else {
            // The web page shows "camera permission denied" and offers manual entry.
            request.deny();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        final String pair = pairUriFrom(intent);
        if (pair == null || webView == null) return;
        // App already running: hand the link to the page. If the page isn't ready yet, reload it
        // with the link so it pairs as soon as it starts.
        String js = "(function(){if(window.__ltHandlePairUri){window.__ltHandlePairUri("
            + org.json.JSONObject.quote(pair) + ");return 'ok';}return 'later';})()";
        webView.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (value == null || !value.contains("ok")) webView.loadUrl(startUrl(pair));
            }
        });
    }

    /** The bundled app page; with a pairing link it connects to that PC straight away. */
    private static String startUrl(String pair) {
        String url = "file:///android_asset/www/index.html?view=mobile&source=apk";
        if (pair == null) return url;
        try {
            return url + "&pair=" + URLEncoder.encode(pair, "UTF-8");
        } catch (java.io.UnsupportedEncodingException e) {
            return url;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_FULLSCREEN,
            WindowManager.LayoutParams.FLAG_FULLSCREEN
        );

        WebView.setWebContentsDebuggingEnabled(true);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#07080a"));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                view.loadUrl(url);
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                return true;
            }

            // The in-app QR scanner asks for the camera. Without this the WebView silently
            // refuses it, so the scanner could never open the camera.
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (hasCameraPermission()) {
                            grantCamera(request);
                        } else if (Build.VERSION.SDK_INT >= 23) {
                            if (pendingCameraRequest != null) pendingCameraRequest.deny();
                            pendingCameraRequest = request;
                            requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_REQUEST);
                        } else {
                            request.deny();
                        }
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingCameraRequest == request) pendingCameraRequest = null;
            }

            // Attachments: <input type="file"> does nothing in a WebView unless the app opens
            // Android's own picker (photos, files, Drive...) and hands the chosen items back.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFileCallback != null) pendingFileCallback.onReceiveValue(null);
                pendingFileCallback = callback;
                Intent intent;
                try {
                    intent = params.createIntent();
                } catch (Exception e) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.setType("*/*");
                }
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                if (intent.getType() == null || intent.getType().isEmpty()) intent.setType("*/*");
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                try {
                    startActivityForResult(Intent.createChooser(intent, "Attach"), FILE_REQUEST);
                } catch (ActivityNotFoundException e) {
                    pendingFileCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });

        setContentView(webView);
        // Opened by a scanned QR code (camera app or the PC's /pair page): pair right away.
        webView.loadUrl(startUrl(pairUriFrom(getIntent())));
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_REQUEST || pendingFileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                result = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) result[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                result = new Uri[] { data.getData() };
            }
        }
        pendingFileCallback.onReceiveValue(result);
        pendingFileCallback = null;
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
`;
fs.writeFileSync(path.join(BUILD_DIR, 'src', 'com', 'lazyterm', 'app', 'MainActivity.java'), mainActivityJava);

// 6. Copy frontend built dist files to assets/www
console.log('2. Syncing frontend web assets into APK assets/www...');
const distDir = path.join(PROJECT_ROOT, 'dist');
if (fs.existsSync(distDir)) {
  fs.cpSync(distDir, path.join(BUILD_DIR, 'assets', 'www'), { recursive: true });
  // Avoid embedding downloads inside the APK itself
  const nestedDownloads = path.join(BUILD_DIR, 'assets', 'www', 'downloads');
  if (fs.existsSync(nestedDownloads)) {
    fs.rmSync(nestedDownloads, { recursive: true, force: true });
  }
}

// 7. Compile resources with AAPT2
console.log('3. Compiling resources with aapt2...');
const resZip = path.join(BUILD_DIR, 'compiled_res.zip');
execSync(`"${aapt2}" compile --dir "${path.join(BUILD_DIR, 'res')}" -o "${resZip}"`, { stdio: 'inherit' });

// 8. Link resources with AAPT2
console.log('4. Linking resources with aapt2...');
const unalignedApk = path.join(BUILD_DIR, 'unaligned.apk');
execSync(`"${aapt2}" link -I "${ANDROID_JAR}" --manifest "${path.join(BUILD_DIR, 'AndroidManifest.xml')}" -o "${unalignedApk}" "${resZip}" --java "${path.join(BUILD_DIR, 'src')}" --auto-add-overlay`, { stdio: 'inherit' });

// 9. Compile Java sources
console.log('5. Compiling Java sources with javac...');
const javaFiles = [
  path.join(BUILD_DIR, 'src', 'com', 'lazyterm', 'app', 'R.java'),
  path.join(BUILD_DIR, 'src', 'com', 'lazyterm', 'app', 'MainActivity.java')
].map(f => `"${f}"`).join(' ');

execSync(`"${javac}" -cp "${ANDROID_JAR}" -d "${path.join(BUILD_DIR, 'bin', 'classes')}" ${javaFiles}`, { stdio: 'inherit' });

// 10. Compile bytecode to Dalvik dex with d8
console.log('6. Compiling Dalvik bytecode with d8...');
const classesDir = path.join(BUILD_DIR, 'bin', 'classes');
const dexOutputDir = path.join(BUILD_DIR, 'bin', 'dex');

function getAllFiles(dir) {
  let results = [];
  const list = fs.readdirSync(dir);
  list.forEach(file => {
    file = path.join(dir, file);
    const stat = fs.statSync(file);
    if (stat && stat.isDirectory()) {
      results = results.concat(getAllFiles(file));
    } else if (file.endsWith('.class')) {
      results.push(file);
    }
  });
  return results;
}
const classFiles = getAllFiles(classesDir);
const d8Args = ['--min-api', '21', '--lib', ANDROID_JAR, '--output', dexOutputDir, ...classFiles];

// Inner classes are named like MainActivity$1.class, so never pass them through a POSIX shell.
if (IS_WIN) {
  execSync(`"${d8}" ${d8Args.map((a) => `"${a}"`).join(' ')}`, { env: javaEnv, shell: true, stdio: 'inherit' });
} else {
  execFileSync(d8, d8Args, { env: javaEnv, stdio: 'inherit' });
}

// 11. Add classes.dex and assets using Java jar tool with Unix forward slashes
console.log('7. Packaging classes.dex and assets with Unix forward slashes...');
const originalCwd = process.cwd();

// Add classes.dex
process.chdir(path.join(BUILD_DIR, 'bin', 'dex'));
execSync(`"${jar}" uf "${unalignedApk}" classes.dex`, { stdio: 'inherit' });

// Add assets/ directory
process.chdir(BUILD_DIR);
execSync(`"${jar}" uf "${unalignedApk}" assets`, { stdio: 'inherit' });

process.chdir(originalCwd);

// 12. Zipalign the package (4-byte alignment)
console.log('8. Aligning package with zipalign...');
const alignedApk = path.join(BUILD_DIR, 'aligned.apk');
execSync(`"${zipalign}" -f -p 4 "${unalignedApk}" "${alignedApk}"`, { stdio: 'inherit' });

// 13. Sign the APK with apksigner (v1, v2, v3 enabled, min-sdk 21)
console.log('9. Signing APK with apksigner (v1, v2, v3 schemes)...');
execSync(`"${apksigner}" sign --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --min-sdk-version 21 --ks "${KEYSTORE}" --ks-pass env:LT_KS_PASS --key-pass env:LT_KEY_PASS --ks-key-alias "${KEY_ALIAS}" "${alignedApk}"`, {
  env: { ...javaEnv, LT_KS_PASS: KS_PASS, LT_KEY_PASS: KEY_PASS },
  shell: true,
  stdio: 'inherit'
});

// 14. Verify APK signature
console.log('10. Verifying APK signature...');
execSync(`"${apksigner}" verify --verbose "${alignedApk}"`, {
  env: javaEnv,
  shell: true,
  stdio: 'inherit'
});

// 15. Copy output to dist-apk/LazyTerminal.apk (CI attaches it to the GitHub Release)
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
const targetApk = path.join(OUTPUT_DIR, 'LazyTerminal.apk');
fs.copyFileSync(alignedApk, targetApk);

const stats = fs.statSync(targetApk);
console.log(`\nSUCCESS: Android APK v${VERSION_NAME} (${VERSION_CODE}) built and signed.`);
console.log(`Location: ${targetApk}`);
console.log(`Size: ${(stats.size / 1024).toFixed(1)} KB (${stats.size} bytes)`);
