import React, { useState } from 'react';
import {
  ArrowRight,
  Fingerprint,
  Loader2,
  LogIn,
  LogOut,
  Monitor,
  Smartphone,
  Users,
} from 'lucide-react';
import officeStudioImg from '../assets/images/switcher_office_atelier_1798400029529.jpg';
import fieldMobileImg from '../assets/images/switcher_field_mobile_1798400029195.jpg';
import bundledChangelog from '../releaseNotes.json';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import { useTeam } from '../context/TeamContext';
import {
  formatUserVersion,
  parseChangelogEntries,
  readBuildInfoFromEnv,
} from '../utils/appUpdater';
import { PWAInstallButton } from './PWAInstallButton';
import { VersionLogModal } from './VersionLogModal';

const SWITCHER_CHANGELOG = parseChangelogEntries(bundledChangelog);

interface AppSwitcherHomeProps {
  onOpenOffice: () => void;
  onOpenMobile: () => void;
  onOpenTeam: () => void;
}

const OFFICE_CAPABILITIES = [
  {
    label: '4 Vorlagen',
    detail: 'Reinweiß, Gravur, Tintenabdruck & Erinnerungskarte',
  },
  {
    label: 'Echtheitsprüfung',
    detail: '1:1-Deckungsvergleich, Skalierung & Rotation',
  },
  {
    label: 'Übergabe & Archiv',
    detail: 'Kunden-USB-Stick, ZIP-Paket & Firmenarchiv',
  },
] as const;

const FIELD_CAPABILITIES = [
  {
    label: 'Live-Prüfring',
    detail: 'Schärfe-Erkennung & ruhige automatische Auslösung',
  },
  {
    label: 'Offline-Tresor',
    detail: 'Sichere Aufnahme vor Ort auch ganz ohne Empfang',
  },
  {
    label: 'Direkt-Abgleich',
    detail: 'Automatische Übergabe ins eigene Konto oder Team',
  },
] as const;

export const AppSwitcherHome: React.FC<AppSwitcherHomeProps> = ({
  onOpenOffice,
  onOpenMobile,
  onOpenTeam,
}) => {
  const { user, isSigningIn, signInWithGoogle, signOutUser } = useFirebaseAuth();
  const { profile, team, incomingInvites } = useTeam();
  const [officeImgError, setOfficeImgError] = useState(false);
  const [fieldImgError, setFieldImgError] = useState(false);
  const [versionLogOpen, setVersionLogOpen] = useState(false);
  const currentVersion = readBuildInfoFromEnv('buero').version;

  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#F6F4EE] text-[#1F1E1B]">
      {/* Top Bar — compact single-row 3-zone header */}
      <header className="shrink-0 border-b border-[#E4DFD4] bg-[#F6F4EE]/95 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="mx-auto flex h-13 max-w-6xl items-center justify-between gap-3 px-3.5 sm:h-15 sm:px-8">
          <div className="flex items-center gap-2 shrink-0 sm:gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#2F4F42] text-white sm:h-9 sm:w-9">
              <Fingerprint className="h-4 w-4 sm:h-4.5 sm:w-4.5" aria-hidden="true" />
            </div>
            <span className="text-[15px] font-semibold tracking-tight text-[#1F1E1B] whitespace-nowrap sm:text-base">
              AbdruckAtelier
            </span>
          </div>

          <div className="hidden items-center gap-2 text-xs text-[#69655C] lg:flex">
            {user ? (
              <>
                <span className="max-w-[220px] truncate">{user.email}</span>
                {profile?.userCode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[#2F4F42] tabular-nums">
                      {profile.userCode}
                    </span>
                  </>
                )}
              </>
            ) : (
              <span>Büro-Arbeitsplatz · Außenteam-Aufnahme</span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0 sm:gap-2">
            <button
              type="button"
              data-testid="switcher-team-btn"
              onClick={onOpenTeam}
              className="relative inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-2.5 text-xs font-medium text-[#2A3B33] transition-colors hover:border-[#4A6B5D]/50 hover:bg-[#F1F5F3] whitespace-nowrap sm:min-h-[38px] sm:px-3"
            >
              <Users className="h-3.5 w-3.5 text-[#3B5E4F]" aria-hidden="true" />
              {team ? (
                <span className="max-w-[84px] truncate sm:max-w-[140px]">{team.name}</span>
              ) : (
                <>
                  <span className="sm:hidden">Team</span>
                  <span className="hidden sm:inline">Team &amp; ID</span>
                </>
              )}
              {incomingInvites.length > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#2F4F42] px-1 text-[10px] font-semibold text-white tabular-nums">
                  {incomingInvites.length}
                </span>
              )}
            </button>

            <div className="hidden sm:block">
              <PWAInstallButton />
            </div>

            {user ? (
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-2.5 text-xs font-medium text-[#4D4A43] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap sm:min-h-[38px] sm:px-3"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Abmelden</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#2F4F42] px-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#243E34] disabled:opacity-60 whitespace-nowrap sm:min-h-[38px] sm:px-3.5"
              >
                {isSigningIn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{isSigningIn ? 'Anmeldung…' : 'Anmelden'}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Zero-Scroll Full-Viewport Split Workspace Stage */}
      <main className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col justify-between gap-3 px-3.5 py-3.5 sm:gap-5 sm:px-8 sm:py-6">
        {/* Compact Editorial Intro */}
        <section className="shrink-0">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[#6B675E] sm:gap-2 sm:text-xs">
            <span>Arbeitsbereich</span>
            <span aria-hidden="true">·</span>
            <span>Links Büro</span>
            <span aria-hidden="true">/</span>
            <span>Rechts Außenteam</span>
          </div>
          <div className="mt-1 flex flex-col justify-between gap-1 lg:flex-row lg:items-end lg:gap-4">
            <h1 className="text-[clamp(1.35rem,3vw,2.45rem)] font-semibold leading-[1.12] tracking-tight text-[#1E1D1A]">
              Womit möchten Sie arbeiten?
            </h1>
            <p className="text-xs leading-snug text-[#5C5850] sm:text-sm lg:max-w-md lg:text-right">
              Klar getrennte Bereiche mit automatischer Synchronisation im Konto oder Team.
            </p>
          </div>
        </section>

        {/* Two-Column Split Stage — Strictly Left: Büro, Right: Außenteam on BOTH Mobile & Desktop */}
        <section
          aria-label="Anwendungsauswahl"
          className="grid min-h-0 flex-1 grid-cols-2 items-stretch gap-2.5 sm:gap-5 lg:gap-7"
        >
          {/* LEFT: Büro (AbdruckAtelier Desktop) */}
          <article
            data-testid="switcher-card-buero"
            className="group flex min-h-0 flex-col overflow-hidden rounded-[20px] border border-[#E2DDD2] bg-white shadow-xs transition-all duration-200 hover:border-[#3D6051] hover:shadow-md sm:rounded-[26px]"
          >
            {/* Dynamic-Height Editorial Visual Header */}
            <button
              type="button"
              onClick={onOpenOffice}
              aria-label="AbdruckAtelier Büro-App öffnen"
              className="relative block min-h-[120px] flex-1 w-full overflow-hidden bg-[#E9E6DE] text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#2F4F42]"
            >
              {!officeImgError ? (
                <img
                  src={officeStudioImg}
                  alt="Ruhiger Büro-Arbeitsplatz mit Erinnerungskarte, Fingerabdruck und USB-Stick"
                  referrerPolicy="no-referrer"
                  onError={() => setOfficeImgError(true)}
                  className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#DDE7E2] via-[#ECEAE3] to-[#DFDDD5]">
                  <Monitor className="h-10 w-10 text-[#2F4F42]/50 sm:h-12 sm:w-12" aria-hidden="true" />
                </div>
              )}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#182620]/85 via-[#182620]/25 to-transparent"
              />
              <div className="absolute inset-x-3 bottom-3 flex items-end justify-between gap-2 sm:inset-x-6 sm:bottom-5">
                <div className="min-w-0">
                  <p className="text-[10px] font-medium tracking-wide text-[#DCE9E2] sm:text-xs">
                    <span className="sm:hidden">01 · Desktop</span>
                    <span className="hidden sm:inline">01 · Büro-Arbeitsplatz</span>
                  </p>
                  <h2 className="mt-0.5 text-[17px] font-semibold leading-tight tracking-tight text-white sm:text-2xl">
                    <span className="sm:hidden">Büro</span>
                    <span className="hidden sm:inline">AbdruckAtelier — Büro</span>
                  </h2>
                </div>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white backdrop-blur-sm sm:h-10 sm:w-10 sm:rounded-xl">
                  <Monitor className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                </span>
              </div>
            </button>

            {/* Structured Editorial Body */}
            <div className="flex shrink-0 flex-col justify-between p-3 sm:p-5 lg:p-6">
              <div>
                <p className="text-[12px] leading-snug text-[#524F48] sm:hidden">
                  Abdrücke prüfen, 4 Vorlagen gestalten &amp; geordnet auf USB übergeben.
                </p>
                <p className="hidden text-sm leading-relaxed text-[#524F48] sm:block lg:text-[15px]">
                  Für den Büro-PC: Fingerabdrücke aus dem Außenteam prüfen, verfeinern, als
                  Erinnerungskarte oder Tintenabdruck gestalten und geordnet übergeben.
                </p>

                <dl className="mt-3.5 hidden divide-y divide-[#EFECE4] border-y border-[#EFECE4] md:block">
                  {OFFICE_CAPABILITIES.map((item) => (
                    <div
                      key={item.label}
                      className="flex items-baseline justify-between gap-4 py-2"
                    >
                      <dt className="text-xs font-semibold text-[#23221F] whitespace-nowrap lg:text-[13px]">
                        {item.label}
                      </dt>
                      <dd className="truncate text-right text-xs text-[#66625A] lg:text-[13px]">
                        {item.detail}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="mt-3 sm:mt-4 lg:mt-5">
                <button
                  type="button"
                  data-testid="open-office-app-btn"
                  onClick={onOpenOffice}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-xl bg-[#2F4F42] px-3 py-2.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#233D32] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2F4F42] active:scale-[0.99] whitespace-nowrap sm:min-h-[50px] sm:rounded-2xl sm:px-5 sm:text-sm"
                >
                  <span className="sm:hidden">Büro öffnen</span>
                  <span className="hidden sm:inline">Büro-App öffnen</span>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 transition-transform duration-150 group-hover:translate-x-1 sm:h-4.5 sm:w-4.5"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </article>

          {/* RIGHT: Außenteam (AbdruckMobil Smartphone) */}
          <article
            data-testid="switcher-card-mobil"
            className="group flex min-h-0 flex-col overflow-hidden rounded-[20px] border border-[#E2DDD2] bg-white shadow-xs transition-all duration-200 hover:border-[#7B623B] hover:shadow-md sm:rounded-[26px]"
          >
            {/* Dynamic-Height Editorial Visual Header */}
            <button
              type="button"
              onClick={onOpenMobile}
              aria-label="AbdruckMobil Außenteam-App öffnen"
              className="relative block min-h-[120px] flex-1 w-full overflow-hidden bg-[#EAE5DC] text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#23221F]"
            >
              {!fieldImgError ? (
                <img
                  src={fieldMobileImg}
                  alt="Mattschwarzes Smartphone auf warmem Naturstein neben feinem Leinen für den Außeneinsatz"
                  referrerPolicy="no-referrer"
                  onError={() => setFieldImgError(true)}
                  className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#EDE6D9] via-[#EAE5DC] to-[#DFD8CA]">
                  <Smartphone className="h-10 w-10 text-[#785E36]/55 sm:h-12 sm:w-12" aria-hidden="true" />
                </div>
              )}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#1C1A17]/85 via-[#1C1A17]/26 to-transparent"
              />
              <div className="absolute inset-x-3 bottom-3 flex items-end justify-between gap-2 sm:inset-x-6 sm:bottom-5">
                <div className="min-w-0">
                  <p className="text-[10px] font-medium tracking-wide text-[#E7DAC4] sm:text-xs">
                    <span className="sm:hidden">02 · Smartphone</span>
                    <span className="hidden sm:inline">02 · Smartphone vor Ort</span>
                  </p>
                  <h2 className="mt-0.5 text-[17px] font-semibold leading-tight tracking-tight text-white sm:text-2xl">
                    <span className="sm:hidden">Außenteam</span>
                    <span className="hidden sm:inline">AbdruckMobil — Außenteam</span>
                  </h2>
                </div>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white backdrop-blur-sm sm:h-10 sm:w-10 sm:rounded-xl">
                  <Smartphone className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                </span>
              </div>
            </button>

            {/* Structured Editorial Body */}
            <div className="flex shrink-0 flex-col justify-between p-3 sm:p-5 lg:p-6">
              <div>
                <p className="text-[12px] leading-snug text-[#524F48] sm:hidden">
                  Geführte Aufnahme vor Ort, Offline-Tresor &amp; Direkt-Abgleich ins Büro.
                </p>
                <p className="hidden text-sm leading-relaxed text-[#524F48] sm:block lg:text-[15px]">
                  Für das Smartphone unterwegs: Fingerabdrücke ruhig und präzise abnehmen, lokal
                  im Tresor sichern und direkt ans Büro übermitteln.
                </p>

                <dl className="mt-3.5 hidden divide-y divide-[#EFECE4] border-y border-[#EFECE4] md:block">
                  {FIELD_CAPABILITIES.map((item) => (
                    <div
                      key={item.label}
                      className="flex items-baseline justify-between gap-4 py-2"
                    >
                      <dt className="text-xs font-semibold text-[#23221F] whitespace-nowrap lg:text-[13px]">
                        {item.label}
                      </dt>
                      <dd className="truncate text-right text-xs text-[#66625A] lg:text-[13px]">
                        {item.detail}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="mt-3 sm:mt-4 lg:mt-5">
                <button
                  type="button"
                  data-testid="open-mobile-app-btn"
                  onClick={onOpenMobile}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-xl bg-[#23221F] px-3 py-2.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#141311] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#23221F] active:scale-[0.99] whitespace-nowrap sm:min-h-[50px] sm:rounded-2xl sm:px-5 sm:text-sm"
                >
                  <span className="sm:hidden">Mobil öffnen</span>
                  <span className="hidden sm:inline">Außenteam-App öffnen</span>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 transition-transform duration-150 group-hover:translate-x-1 sm:h-4.5 sm:w-4.5"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </article>
        </section>

        {/* Quiet Single-Line Context Footer Strip */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[#E4DFD4] pt-2.5 text-[11px] text-[#6C685F] sm:pt-3 sm:text-xs">
          <div className="min-w-0 truncate">
            {user ? (
              <span>
                {team ? `Team: ${team.name}` : 'Privatmodus'}
                {profile?.userCode ? ` · ID ${profile.userCode}` : ''}
              </span>
            ) : (
              <>
                <span className="sm:hidden">Daten privat · Team per ID-Einladung</span>
                <span className="hidden sm:inline">
                  Eigene Fälle bleiben streng privat · Team-Zugriff nur per persönlicher
                  ID-Einladung
                </span>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-3 whitespace-nowrap">
            <button
              type="button"
              data-testid="switcher-version-log-btn"
              onClick={() => setVersionLogOpen(true)}
              className="font-medium text-[#5D5951] underline-offset-4 transition-colors hover:text-[#1F1E1B] hover:underline"
            >
              {formatUserVersion(currentVersion)}
            </button>
            <span aria-hidden="true" className="text-[#C8C2B5]">
              ·
            </span>
            <button
              type="button"
              data-testid="switcher-footer-team-btn"
              onClick={onOpenTeam}
              className="font-medium text-[#2F4F42] underline-offset-4 transition-colors hover:underline"
            >
              <span className="sm:hidden">Team &amp; ID</span>
              <span className="hidden sm:inline">Teamverwaltung &amp; ID</span>
            </button>
          </div>
        </footer>
      </main>

      <VersionLogModal
        isOpen={versionLogOpen}
        onClose={() => setVersionLogOpen(false)}
        entries={SWITCHER_CHANGELOG}
        currentVersion={currentVersion}
      />
    </div>
  );
};
