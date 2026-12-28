import React from 'react';
import { ArrowLeft, Fingerprint, Monitor, Smartphone, Users } from 'lucide-react';
import { useTeam } from '../context/TeamContext';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import { TeamManagementPanel } from './TeamManagementPanel';

interface TeamManagementPageProps {
  onBack: () => void;
  backLabel?: string;
  onOpenOffice?: () => void;
  onOpenMobile?: () => void;
  onOpenCaseInOffice?: (caseId: string) => void;
}

export const TeamManagementPage: React.FC<TeamManagementPageProps> = ({
  onBack,
  backLabel = 'Zurück',
  onOpenOffice,
  onOpenMobile,
  onOpenCaseInOffice,
}) => {
  const { user } = useFirebaseAuth();
  const { team } = useTeam();
  const isActiveTeamView = Boolean(user && team);

  return (
    <div
      data-testid="team-management-page"
      className="flex min-h-screen flex-col bg-[#F6F4EE] text-[#1F1E1B]"
    >
      {/* Dedicated Top Bar */}
      <header className="sticky top-0 z-20 border-b border-[#E4DFD4] bg-[#F6F4EE]/95 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:h-16 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              data-testid="team-page-back-btn"
              onClick={onBack}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-3 text-xs font-medium text-[#2E3431] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>{backLabel}</span>
            </button>

            <div className="hidden items-center gap-2 sm:flex">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#2F4F42] text-white">
                <Fingerprint className="h-4 w-4" aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold tracking-tight text-[#1F1E1B] whitespace-nowrap">
                AbdruckAtelier
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {onOpenOffice && (
              <button
                type="button"
                onClick={onOpenOffice}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-3 text-xs font-medium text-[#2F4F42] transition-colors hover:bg-[#EDF3F0] whitespace-nowrap"
              >
                <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Büro</span>
              </button>
            )}
            {onOpenMobile && (
              <button
                type="button"
                onClick={onOpenMobile}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-3 text-xs font-medium text-[#23221F] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
              >
                <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Außenteam</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-8 sm:py-8">
        {!isActiveTeamView && (
          <div className="mb-6 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-[#6B675E]">
                <Users className="h-3.5 w-3.5 text-[#2F4F42]" aria-hidden="true" />
                <span>Benutzer-ID · Team-ID Beitritt · Teamleader-Verwaltung</span>
              </div>
              <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#1F1E1B] sm:text-3xl">
                Teamverwaltung &amp; Einladungen
              </h1>
            </div>
            <p className="max-w-lg text-balance text-xs leading-relaxed text-[#5C5850] sm:text-right sm:text-sm">
              Eigene Fälle bleiben privat. Gründen Sie Ihr Team für die gemeinsame Teamansicht oder
              treten Sie per Team-ID bei.
            </p>
          </div>
        )}

        <TeamManagementPanel
          layout="page"
          onOpenOffice={onOpenOffice}
          onOpenMobile={onOpenMobile}
          onOpenCaseInOffice={onOpenCaseInOffice}
        />
      </main>
    </div>
  );
};
