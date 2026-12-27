import React, { useEffect } from 'react';
import { Users, X } from 'lucide-react';
import { useTeam } from '../context/TeamContext';
import { TeamManagementPanel } from './TeamManagementPanel';

interface TeamManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenCaseInOffice?: (caseId: string) => void;
}

export const TeamManagementModal: React.FC<TeamManagementModalProps> = ({
  isOpen,
  onClose,
  onOpenCaseInOffice,
}) => {
  const { busyAction, team } = useTeam();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyAction) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, busyAction, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={team ? `Teamansicht ${team.name}` : 'Benutzer-ID und Teamverwaltung'}
    >
      <div
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-[#E2DDD4] bg-[#F6F4EE] shadow-2xl transition-all ${
          team ? 'max-w-5xl' : 'max-w-3xl'
        }`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#E6E2D8] bg-white px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#2F4F42]/10 text-[#2F4F42]">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#1F2421]">
                {team ? `Teamansicht · ${team.name}` : 'Benutzer-ID & Teamverwaltung'}
              </h2>
              <p className="text-xs text-[#6B675E]">
                {team
                  ? 'Verwalten Sie hier Ihre Team-ID, gemeinsame Fälle und Mitglieder.'
                  : 'Eigene Daten bleiben streng privat – nur per ID-Einladung im Team werden Fälle geteilt.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#6B675E] transition-colors hover:bg-[#F3F0E9] hover:text-[#1F2421]"
            aria-label="Schließen"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          <TeamManagementPanel
            layout="modal"
            onOpenOffice={onClose}
            onOpenCaseInOffice={onOpenCaseInOffice}
          />
        </div>
      </div>
    </div>
  );
};
