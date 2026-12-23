# AbdruckAtelier & AbdruckMobil

Gemeinsames Repository mit **zwei sauber getrennten Anwendungen** für die Fingerabdruck-Verarbeitung im Büro und im Außendienst:

## Enthaltene Anwendungen

### 1. Büro-Desktop-App (`AbdruckAtelier`)
- **Direktaufruf:** `/buero` (z. B. `http://localhost:3000/buero`)
- **Quellcode:** `src/apps/desktop/DesktopOfficeApp.tsx`, `src/components/*`, `src/services/storageService.ts`, `src/services/geminiService.ts`
- **Funktionen:**
  - Fallübersicht mit Suche, Status-Filtern (`Alle`, `Neu`, `In Arbeit`, `Erledigt`) und Sortierung (A–Z / Datum)
  - 3-Schritt-Ablauf: `1. Abdruck wählen` → `2. Aufbereiten & Prüfen` → `3. Übergabe & Ablage`
  - 3 feste Stil-Vorlagen (*Klassisch Reinweiß*, *Gravur & Schmuck Transparent*, *Edle Erinnerungskarte*)
  - 1:1 Echtheitsprüfung (Vorher/Nachher-Schieberegler & Deckungsprüfung in Rot)
  - USB-Stick-Übergabe mit Standard-Begleitdokumenten, automatische Firmenarchiv-Ablage (`01_Original` / `02_Fertig`) und ZIP-Fallback
  - Automatischer Empfang neuer Fälle aus der Außenteam-App

### 2. Außenteam-Smartphone-App (`AbdruckMobil`)
- **Direktaufruf:** `/mobil` (z. B. `http://localhost:3000/mobil`)
- **Quellcode:** `src/apps/mobile/MobileFieldApp.tsx`, `src/components/field/*`, `src/field/*`, `src/services/syncService.ts`
- **Funktionen:**
  - Mobile-First Fallgalerie (Lokaler Tresor in IndexedDB, offlinefähig)
  - Intelligente Namenszerlegung inkl. Titel (`Dr.`, `Ing.`, `Prof.`) und 1-Klick-Tausch
  - Vollbild-Kamera-Assistent mit Oval-Rahmen, Live-Prüfring (Rot/Gelb/Grün), automatischer Auslösung, Live-Linienansicht, Zoom (`1× / 1,5× / 2×`), Licht und Demo-Kamera-Fallback
  - Sofort-Prüfung, mehrere Finger pro Fall, Direkt-Übertragung ans Büro und ZIP-Export

### Gemeinsamer Server & Router
- `src/App.tsx`: Startauswahl (`/`) sowie direktes Routing zu `/buero` und `/mobil`
- `server.ts`: Gemeinsamer Express-Server für die Gemini-Freistellung (`/api/process-fingerprint`) und den Live-Datenaustausch zwischen Außenteam und Büro (`/api/sync-case`, `/api/synced-cases`)

## Lokal starten

```bash
npm install
npm run dev
```

Anschließend im Browser öffnen:
- **Startauswahl:** `http://localhost:3000/`
- **Büro-App (Desktop):** `http://localhost:3000/buero`
- **Außenteam-App (Smartphone):** `http://localhost:3000/mobil`
