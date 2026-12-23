# AbdruckAtelier & AbdruckMobil

Gemeinsames Repository mit **zwei sauber getrennten Anwendungen** für die Fingerabdruck-Verarbeitung im Büro (`AbdruckAtelier`) und im Außendienst (`AbdruckMobil`).

---

## 1. Lokal im Büro starten (Entwicklung & Produktivbetrieb)

### Voraussetzungen
- Node.js 22+
- `.env`-Datei auf Basis von `.env.example` anlegen:

```env
GEMINI_API_KEY="Ihr_Gemini_API_Key"
SYNC_API_TOKEN="Ein_langes_zufaelliges_Passwort_fuer_Geraete"
ARCHIVE_BASE_DIR="/pfad/zum/Firmenarchiv"
ALLOWED_ORIGINS="https://localhost,capacitor://localhost,http://localhost:3000"
DATA_DIR="./data"
```

### Entwicklungsmodus (mit Vite)
```bash
npm install
npm run dev
```
Danach öffnen:
- **Startauswahl:** `http://localhost:3000/`
- **Büro-App (Desktop):** `http://localhost:3000/buero`
- **Außenteam-App (Smartphone):** `http://localhost:3000/mobil`

### Produktivbetrieb im Büro (ohne Entwicklungsserver)
```bash
npm install
npm run build
npm run start:desktop
```
- Alle Außenteam-Fälle, Originalfotos und der gemeinsame Büro-Stand (Fälle & Admin-Einstellungen inkl. Standard-PDFs) werden dauerhaft im Ordner `DATA_DIR` (`./data`) gespeichert – kein Datenverlust bei Neustart und gemeinsamer Stand für mehrere Büro-PCs.
- Ist `ARCHIVE_BASE_DIR` gesetzt, legt die Büro-App Fälle mit 1 Klick direkt im Firmenarchiv (`01_Original` / `02_Fertig`) ab – ohne Browser-Ordnerdialog.
- Angeschlossene USB-Sticks werden vom lokalen Büro-Server erkannt (Systemlaufwerke wie `C:\` sind fest gesperrt) und lassen sich direkt beschreiben.

---

## 2. Getrennte Ziel-Builds (Büro-PC & Smartphone getrennt)

Über `VITE_APP_TARGET` werden beide Apps vollständig voneinander getrennt (keine Startauswahl, keine Wechsel-Buttons zur jeweils anderen App):

```bash
# Nur Büro-Desktop-App (für Tauri / Electron / Büro-Server)
npm run build:buero

# Nur Außenteam-App mit fest voreingestelltem Firmen-Server
VITE_OFFICE_SERVER_URL="https://buero.ihre-firma.de" npm run build:mobil
```

---

## 3. Native Android-App (`.apk`) mit Capacitor bauen

Capacitor (`@capacitor/core`, `@capacitor/filesystem`, `@capacitor/cli`) und `capacitor.config.ts` (`androidScheme: 'https'`, `webDir: 'dist-mobil'`) sind bereits vorkonfiguriert. Originalfotos landen auf Android im privaten App-Ordner (`Directory.Data`, nicht in der Handy-Galerie sichtbar und vor Browser-Speicherbereinigung geschützt).

```bash
# 1. Android-Projekt einmalig anlegen
npx cap add android

# 2. Kamera- & Berechtigungs-Vorlagen übernehmen
cp android-templates/AndroidManifest.xml android/app/src/main/AndroidManifest.xml
cp android-templates/MainActivity.java android/app/src/main/java/de/abdruckatelier/mobil/MainActivity.java

# 3. Außenteam-App mit Ihrer Büro-Adresse bauen & nach Android synchronisieren
VITE_OFFICE_SERVER_URL="https://buero.ihre-firma.de" npm run android:sync

# 4. In Android Studio öffnen und APK / AAB erstellen
npx cap open android
```

---

## 4. Tests ausführen

```bash
npm test
npm run lint
```
