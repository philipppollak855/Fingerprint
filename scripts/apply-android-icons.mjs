import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const androidResDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'res');
const png512 = path.join(rootDir, 'public', 'pwa-512x512.png');
const png192 = path.join(rootDir, 'public', 'pwa-192x192.png');

if (!fs.existsSync(androidResDir)) {
  console.error(`Fehler: Android-Res-Ordner nicht gefunden: ${androidResDir}`);
  process.exit(1);
}

// 1. Write exact matching Adaptive Icon vector foreground (identical to public/icon.svg & Desktop EXE)
const drawableDir = path.join(androidResDir, 'drawable');
fs.mkdirSync(drawableDir, { recursive: true });

const adaptiveForegroundXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:translateX="18"
        android:translateY="18"
        android:scaleX="0.140625"
        android:scaleY="0.140625">
        <path
            android:pathData="M142,292 C142,224 192,168 256,168 C320,168 370,224 370,292 C370,318 366,346 356,370"
            android:strokeWidth="18"
            android:strokeColor="#FDFCF8"
            android:strokeLineCap="round"
            android:strokeLineJoin="round" />
        <path
            android:pathData="M178,326 C174,314 172,303 172,292 C172,244 209,204 256,204 C303,204 340,244 340,292 C340,328 332,358 316,386"
            android:strokeWidth="18"
            android:strokeColor="#FDFCF8"
            android:strokeLineCap="round"
            android:strokeLineJoin="round" />
        <path
            android:pathData="M214,358 C206,336 202,315 202,292 C202,263 226,240 256,240 C286,240 310,263 310,292 C310,334 300,366 280,396"
            android:strokeWidth="18"
            android:strokeColor="#FDFCF8"
            android:strokeLineCap="round"
            android:strokeLineJoin="round" />
        <path
            android:pathData="M256,276 C270,276 278,286 278,300 C278,334 270,362 254,392"
            android:strokeWidth="18"
            android:strokeColor="#FDFCF8"
            android:strokeLineCap="round"
            android:strokeLineJoin="round" />
        <path
            android:pathData="M242,308 C240,334 234,358 224,380"
            android:strokeWidth="18"
            android:strokeColor="#FDFCF8"
            android:strokeLineCap="round"
            android:strokeLineJoin="round" />
        <path
            android:pathData="M158,188 C182,154 216,134 256,134 C300,134 338,156 360,194"
            android:strokeWidth="18"
            android:strokeColor="#FDFCF8"
            android:strokeLineCap="round"
            android:strokeLineJoin="round" />
    </group>
</vector>
`;
fs.writeFileSync(path.join(drawableDir, 'ic_launcher_foreground.xml'), adaptiveForegroundXml, 'utf8');

// Remove Capacitor's default drawable background/v24 foreground xml if present
for (const stale of [
  path.join(androidResDir, 'drawable-v24', 'ic_launcher_foreground.xml'),
  path.join(androidResDir, 'drawable', 'ic_launcher_background.xml'),
]) {
  if (fs.existsSync(stale)) {
    fs.unlinkSync(stale);
  }
}

// 2. Set adaptive icon background color to exact AbdruckAtelier sage green (#4A6B5D)
const valuesDir = path.join(androidResDir, 'values');
fs.mkdirSync(valuesDir, { recursive: true });
const bgXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#4A6B5D</color>
</resources>
`;
fs.writeFileSync(path.join(valuesDir, 'ic_launcher_background.xml'), bgXml, 'utf8');

// 3. Point mipmap-anydpi-v26 adaptive launcher icons directly to our vector foreground + sage background
const anydpiDir = path.join(androidResDir, 'mipmap-anydpi-v26');
fs.mkdirSync(anydpiDir, { recursive: true });
const adaptiveIconXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;
fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), adaptiveIconXml, 'utf8');
fs.writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), adaptiveIconXml, 'utf8');

// 4. Replace legacy mipmap PNGs across all densities so older launchers also show the exact same icon
const mipmapDensities = [
  { dir: 'mipmap-mdpi', src: png192 },
  { dir: 'mipmap-hdpi', src: png192 },
  { dir: 'mipmap-xhdpi', src: png192 },
  { dir: 'mipmap-xxhdpi', src: png512 },
  { dir: 'mipmap-xxxhdpi', src: png512 },
];

for (const { dir, src } of mipmapDensities) {
  const targetDir = path.join(androidResDir, dir);
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(src, path.join(targetDir, 'ic_launcher.png'));
  fs.copyFileSync(src, path.join(targetDir, 'ic_launcher_round.png'));
  // Remove Capacitor's raster foreground PNG so adaptive icon always picks our crisp vector drawable
  const rasterFg = path.join(targetDir, 'ic_launcher_foreground.png');
  if (fs.existsSync(rasterFg)) {
    fs.unlinkSync(rasterFg);
  }
}

console.log('Android App-Icons (Adaptive Vector + Legacy Mipmaps) identisch zum Desktop-Icon eingerichtet.');
