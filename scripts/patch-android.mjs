#!/usr/bin/env node
/* Runs after `npx cap add android` / `npx cap sync android`.
 * Makes three Android-side changes that the web app cannot make for itself:
 *   1. grants the microphone, camera and network permissions in the manifest,
 *   2. turns off cloud backup and cleartext traffic,
 *   3. sets FLAG_SECURE (no screenshots, no thumbnail in the recents screen) and
 *      asks for the mic/camera permissions at startup, so getUserMedia works in
 *      the WebView without a second prompt.
 * Safe to run twice.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ANDROID = 'android';
const MANIFEST = join(ANDROID, 'app/src/main/AndroidManifest.xml');

function fail(msg) {
  console.error('[patch-android] ' + msg);
  process.exit(1);
}

if (!existsSync(MANIFEST)) fail('android/app/src/main/AndroidManifest.xml not found — run `npx cap add android` first.');

/* ------------------------------------------------------------- manifest */
let manifest = readFileSync(MANIFEST, 'utf8');
const before = manifest;

manifest = manifest.replace(/android:allowBackup="true"/g, 'android:allowBackup="false"');
if (!/android:allowBackup=/.test(manifest)) {
  manifest = manifest.replace('<application', '<application\n        android:allowBackup="false"');
}
if (!/android:usesCleartextTraffic=/.test(manifest)) {
  manifest = manifest.replace('<application', '<application\n        android:usesCleartextTraffic="false"');
}

const PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.WAKE_LOCK'
];
const missing = PERMISSIONS.filter((p) => !manifest.includes(`android:name="${p}"`));
if (missing.length) {
  const block = missing.map((p) => `    <uses-permission android:name="${p}" />`).join('\n');
  manifest = manifest.replace('</manifest>', `\n${block}\n</manifest>`);
}
if (!manifest.includes('android.hardware.camera')) {
  manifest = manifest.replace(
    '</manifest>',
    '\n    <uses-feature android:name="android.hardware.camera" android:required="false" />\n</manifest>'
  );
}
if (manifest !== before) {
  writeFileSync(MANIFEST, manifest);
  console.log('[patch-android] manifest updated');
} else {
  console.log('[patch-android] manifest already patched');
}

/* --------------------------------------------------------- MainActivity */
function findMainActivity(dir) {
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      const hit = findMainActivity(p);
      if (hit) return hit;
    } else if (name === 'MainActivity.java' || name === 'MainActivity.kt') {
      return p;
    }
  }
  return null;
}

const javaDir = join(ANDROID, 'app/src/main/java');
const activity = findMainActivity(javaDir);
if (!activity) fail('MainActivity.java/.kt not found under ' + javaDir);

const pkgMatch = readFileSync(activity, 'utf8').match(/^\s*package\s+([\w.]+)/m);
const pkg = pkgMatch ? pkgMatch[1] : 'com.ghostline.chat';

const javaSource = `package ${pkg};

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int GHOSTLINE_PERMISSIONS = 4711;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // No screenshots, no preview thumbnail in the recents screen.
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);

        // WebRTC inside the WebView can only use the mic and camera once the app holds these.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            String[] wanted = new String[] {
                Manifest.permission.RECORD_AUDIO,
                Manifest.permission.CAMERA,
                Manifest.permission.MODIFY_AUDIO_SETTINGS
            };
            boolean needsAsk = false;
            for (String p : wanted) {
                if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                    needsAsk = true;
                    break;
                }
            }
            if (needsAsk) {
                requestPermissions(wanted, GHOSTLINE_PERMISSIONS);
            }
        }
    }
}
`;

const kotlinSource = `package ${pkg}

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val wanted = arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA, Manifest.permission.MODIFY_AUDIO_SETTINGS)
            val needsAsk = wanted.any { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
            if (needsAsk) requestPermissions(wanted, 4711)
        }
    }
}
`;

writeFileSync(activity, activity.endsWith('.kt') ? kotlinSource : javaSource);
console.log('[patch-android] patched ' + activity);
