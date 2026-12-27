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
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import { useTeam } from '../context/TeamContext';
import { PWAInstallButton } from './PWAInstallButton';
import { TeamManagementModal } from './TeamManagementModal';

interface AppSwitcherHomeProps {
  onOpenOffice: () => void;
  onOpenMobile: () => void;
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
}) => {
  const { user, isSigningIn, signInWithGoogle, signOutUser } = useFirebaseAuth();
  const { profile, team, incomingInvites } = useTeam();
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  const [officeImgError, setOfficeImgError] = useState(false);
  const [fieldImgError, setFieldImgError] = useState(false);

  return (
    <div className="relative flex min-h-screen flex-col bg-[#F6F4EE] text-[#1F1E1B]">
      {/* Top Bar — minimal 3-zone editorial header */}
      <header className="border-b border-[#E4DFD4] bg-[#F6F4EE]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:h-16 sm:px-8">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#2F4F42] text-white sm:h-9 sm:w-9">
              <Fingerprint className="h-4.5 w-4.5" aria-hidden="true" />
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
              onClick={() => setTeamModalOpen(true)}
              className="relative inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-2.5 text-xs font-medium text-[#2A3B33] transition-colors hover:border-[#4A6B5D]/50 hover:bg-[#F1F5F3] whitespace-nowrap sm:px-3"
            >
              <Users className="h-3.5 w-3.5 text-[#3B5E4F]" aria-hidden="true" />
              {team ? (
                <span className="max-w-[96px] truncate sm:max-w-[140px]">{team.name}</span>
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
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-2.5 text-xs font-medium text-[#4D4A43] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap sm:px-3"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Abmelden</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2F4F42] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#243E34] disabled:opacity-60 whitespace-nowrap sm:px-3.5"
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

      {/* Main Split-Stage Workspace Chooser */}
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-5 sm:px-8 sm:py-7 lg:py-6">
        {/* Editorial Intro */}
        <section className="flex flex-col gap-1.5 sm:gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#6B675E]">
            <span>Arbeitsbereich</span>
            <span aria-hidden="true">·</span>
            <span>Links Büro</span>
            <span aria-hidden="true">/</span>
            <span>Rechts Außenteam</span>
          </div>
          <div className="flex flex-col justify-between gap-2.5 lg:flex-row lg:items-end">
            <h1 className="text-[clamp(1.75rem,3.2vw,2.55rem)] font-semibold leading-[1.12] tracking-tight text-[#1E1D1A]">
              Womit möchten Sie arbeiten?
            </h1>
            <p className="max-w-md text-sm leading-relaxed text-[#5C5850] lg:text-right">
              Beide Bereiche sind klar getrennt und greifen nahtlos ineinander — privat im eigenen
              Konto oder gemeinsam im Team.
            </p>
          </div>
        </section>

        {/* Mobile Side-by-Side Quick Switch Bar (Left: Büro | Right: Außenteam) */}
        <nav
          aria-label="Schnellwahl Arbeitsbereich"
          className="mt-4 grid grid-cols-2 gap-2.5 md:hidden"
        >
          <button
            type="button"
            data-testid="mobile-quick-office-btn"
            onClick={onOpenOffice}
            className="flex min-h-[54px] items-center justify-between gap-2 rounded-2xl bg-[#2F4F42] px-4 py-3 text-left text-white shadow-xs transition-transform active:scale-[0.98]"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Monitor className="h-4.5 w-4.5 shrink-0 text-[#D7E6DF]" aria-hidden="true" />
              <span className="truncate text-sm font-semibold">Büro</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 opacity-85" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-testid="mobile-quick-field-btn"
            onClick={onOpenMobile}
            className="flex min-h-[54px] items-center justify-between gap-2 rounded-2xl bg-[#23221F] px-4 py-3 text-left text-white shadow-xs transition-transform active:scale-[0.98]"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Smartphone className="h-4.5 w-4.5 shrink-0 text-[#DFD3BC]" aria-hidden="true" />
              <span className="truncate text-sm font-semibold">Außenteam</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 opacity-85" aria-hidden="true" />
          </button>
        </nav>

        {/* Two-Column Visual Workspace Stage — Strictly Left: Büro, Right: Außenteam */}
        <section
          aria-label="Anwendungsauswahl"
          className="mt-5 grid grid-cols-1 items-stretch gap-5 md:mt-6 md:grid-cols-2 lg:gap-7"
        >
          {/* LEFT: Büro (AbdruckAtelier Desktop) */}
          <article
            data-testid="switcher-card-buero"
            className="group flex flex-col overflow-hidden rounded-[26px] border border-[#E2DDD2] bg-white shadow-xs transition-all duration-200 hover:border-[#3D6051] hover:shadow-md"
          >
            {/* Editorial Visual Header */}
            <button
              type="button"
              onClick={onOpenOffice}
              aria-label="AbdruckAtelier Büro-App öffnen"
              className="relative block aspect-[16/8.2] w-full overflow-hidden bg-[#E9E6DE] text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#2F4F42] sm:aspect-[16/8.4]"
            >
              {!officeImgError ? (
                <img
                  src={officeStudioImg}
                  alt="Ruhiger Büro-Arbeitsplatz mit Erinnerungskarte, Fingerabdruck und USB-Stick"
                  referrerPolicy="no-referrer"
                  onError={() => setOfficeImgError(true)}
                  className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#DDE7E2] via-[#ECEAE3] to-[#DFDDD5]">
                  <Monitor className="h-12 w-12 text-[#2F4F42]/50" aria-hidden="true" />
                </div>
              )}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#182620]/82 via-[#182620]/22 to-transparent"
              />
              <div className="absolute inset-x-5 bottom-4 flex items-end justify-between gap-3 sm:inset-x-6 sm:bottom-5">
                <div>
                  <p className="text-xs font-medium tracking-wide text-[#DCE9E2]">
                    01 · Büro-Arbeitsplatz
                  </p>
                  <h2 className="mt-0.5 text-xl font-semibold tracking-tight text-white sm:text-2xl">
                    AbdruckAtelier — Büro
                  </h2>
                </div>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white backdrop-blur-sm">
                  <Monitor className="h-5 w-5" aria-hidden="true" />
                </span>
              </div>
            </button>

            {/* Structured Editorial Body */}
            <div className="flex flex-1 flex-col justify-between p-5 sm:p-6">
              <div>
                <p className="text-sm leading-relaxed text-[#524F48] sm:text-[15px]">
                  Für den Büro-PC: Fingerabdrücke aus dem Außenteam prüfen, verfeinern, als
                  Erinnerungskarte oder Tintenabdruck gestalten und geordnet übergeben.
                </p>

                <dl className="mt-4 divide-y divide-[#EFECE4] border-y border-[#EFECE4]">
                  {OFFICE_CAPABILITIES.map((item) => (
                    <div
                      key={item.label}
                      className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                    >
                      <dt className="text-xs font-semibold text-[#23221F] whitespace-nowrap sm:text-[13px]">
                        {item.label}
                      </dt>
                      <dd className="text-xs text-[#66625A] sm:text-right sm:text-[13px]">
                        {item.detail}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="mt-5">
                <button
                  type="button"
                  data-testid="open-office-app-btn"
                  onClick={onOpenOffice}
                  className="flex min-h-[48px] w-full items-center justify-between rounded-2xl bg-[#2F4F42] px-5 py-3 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#233D32] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2F4F42] active:scale-[0.99] sm:min-h-[50px]"
                >
                  <span>Büro-App öffnen</span>
                  <ArrowRight
                    className="h-4.5 w-4.5 transition-transform duration-150 group-hover:translate-x-1"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </article>

          {/* RIGHT: Außenteam (AbdruckMobil Smartphone) */}
          <article
            data-testid="switcher-card-mobil"
            className="group flex flex-col overflow-hidden rounded-[26px] border border-[#E2DDD2] bg-white shadow-xs transition-all duration-200 hover:border-[#7B623B] hover:shadow-md"
          >
            {/* Editorial Visual Header */}
            <button
              type="button"
              onClick={onOpenMobile}
              aria-label="AbdruckMobil Außenteam-App öffnen"
              className="relative block aspect-[16/8.2] w-full overflow-hidden bg-[#EAE5DC] text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#23221F] sm:aspect-[16/8.4]"
            >
              {!fieldImgError ? (
                <img
                  src={fieldMobileImg}
                  alt="Mattschwarzes Smartphone auf warmem Naturstein neben feinem Leinen für den Außeneinsatz"
                  referrerPolicy="no-referrer"
                  onError={() => setFieldImgError(true)}
                  className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#EDE6D9] via-[#EAE5DC] to-[#DFD8CA]">
                  <Smartphone className="h-12 w-12 text-[#785E36]/55" aria-hidden="true" />
                </div>
              )}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#1C1A17]/82 via-[#1C1A17]/24 to-transparent"
              />
              <div className="absolute inset-x-5 bottom-4 flex items-end justify-between gap-3 sm:inset-x-6 sm:bottom-5">
                <div>
                  <p className="text-xs font-medium tracking-wide text-[#E7DAC4]">
                    02 · Smartphone vor Ort
                  </p>
                  <h2 className="mt-0.5 text-xl font-semibold tracking-tight text-white sm:text-2xl">
                    AbdruckMobil — Außenteam
                  </h2>
                </div>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white backdrop-blur-sm">
                  <Smartphone className="h-5 w-5" aria-hidden="true" />
                </span>
              </div>
            </button>

            {/* Structured Editorial Body */}
            <div className="flex flex-1 flex-col justify-between p-5 sm:p-6">
              <div>
                <p className="text-sm leading-relaxed text-[#524F48] sm:text-[15px]">
                  Für das Smartphone unterwegs: Fingerabdrücke ruhig und präzise abnehmen, lokal
                  im Tresor sichern und direkt ans Büro übermitteln.
                </p>

                <dl className="mt-4 divide-y divide-[#EFECE4] border-y border-[#EFECE4]">
                  {FIELD_CAPABILITIES.map((item) => (
                    <div
                      key={item.label}
                      className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                    >
                      <dt className="text-xs font-semibold text-[#23221F] whitespace-nowrap sm:text-[13px]">
                        {item.label}
                      </dt>
                      <dd className="text-xs text-[#66625A] sm:text-right sm:text-[13px]">
                        {item.detail}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="mt-5">
                <button
                  type="button"
                  data-testid="open-mobile-app-btn"
                  onClick={onOpenMobile}
                  className="flex min-h-[48px] w-full items-center justify-between rounded-2xl bg-[#23221F] px-5 py-3 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#141311] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#23221F] active:scale-[0.99] sm:min-h-[50px]"
                >
                  <span>Außenteam-App öffnen</span>
                  <ArrowRight
                    className="h-4.5 w-4.5 transition-transform duration-150 group-hover:translate-x-1"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </article>
        </section>

        {/* Quiet Context Footer Strip */}
        <footer className="mt-5 flex flex-col gap-2 border-t border-[#E4DFD4] pt-3.5 text-xs text-[#6C685F] sm:mt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {user ? (
              <>
                <span>
                  {team ? `Team aktiv: ${team.name}` : 'Privatmodus · Nur eigene Fälle sichtbar'}
                </span>
                {profile?.userCode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[#2F4F42] tabular-nums">
                      ID {profile.userCode}
                    </span>
                  </>
                )}
              </>
            ) : (
              <span>
                Eigene Fälle bleiben streng privat · Team-Zugriff nur per persönlicher ID-Einladung
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setTeamModalOpen(true)}
            className="self-start font-medium text-[#2F4F42] underline-offset-4 transition-colors hover:underline sm:self-auto whitespace-nowrap"
          >
            Benutzer-ID &amp; Team verwalten
          </button>
        </footer>
      </main>

      <TeamManagementModal isOpen={teamModalOpen} onClose={() => setTeamModalOpen(false)} />
    </div>
  );
};
