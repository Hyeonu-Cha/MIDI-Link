import { FC, useEffect, useRef, useState } from 'react';
import { Profile } from '../types';
import { profileApi } from '../services/api';
import { useModalFocus } from '../hooks/useModalFocus';

interface ProfileSelectorProps {
  profiles: Profile[];
  activeProfile: Profile | null;
  onProfileChange: (profileId: string) => Promise<void>;
  /** A profile was created or deleted. */
  onProfilesChanged: () => Promise<void>;
}

const ProfileSelector: FC<ProfileSelectorProps> = ({ profiles, activeProfile, onProfileChange, onProfilesChanged }) => {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [createError, setCreateError] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const createDialogRef = useRef<HTMLDivElement>(null);
  const deleteDialogRef = useRef<HTMLDivElement>(null);

  useModalFocus(showCreateForm, createDialogRef);
  useModalFocus(showDeleteConfirm, deleteDialogRef);

  useEffect(() => {
    if (!showCreateForm && !showDeleteConfirm) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showCreateForm) setShowCreateForm(false);
        if (showDeleteConfirm) {
          setShowDeleteConfirm(false);
          setDeleteError('');
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showCreateForm, showDeleteConfirm]);

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProfileName.trim()) return;
    try {
      const profileId = await profileApi.createProfile(newProfileName.trim(), newProfileDescription.trim() || undefined);
      await onProfileChange(profileId);
      await onProfilesChanged();
      setNewProfileName('');
      setNewProfileDescription('');
      setCreateError('');
      setShowCreateForm(false);
    } catch (error) {
      console.error('Failed to create profile:', error);
      setCreateError('Failed to create profile: ' + error);
    }
  };

  const handleDeleteProfile = async () => {
    if (!activeProfile) return;
    try {
      await profileApi.deleteProfile(activeProfile.id);
      setShowDeleteConfirm(false);
      setDeleteError('');
      await onProfilesChanged();
    } catch (error) {
      console.error('Failed to delete profile:', error);
      setDeleteError('Failed to delete profile: ' + error);
    }
  };

  const mappingCount = activeProfile ? Object.keys(activeProfile.mappings).length : 0;

  return (
    <div data-testid="profile-selector" className="space-y-3">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <select
            data-testid="profile-dropdown"
            aria-label="Active profile"
            value={activeProfile?.id || ''}
            onChange={(e) => e.target.value && onProfileChange(e.target.value)}
            className="field-input h-9 text-sm"
          >
            <option value="">Select a profile</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-base" aria-hidden="true">
            expand_more
          </span>
        </div>
        <button
          data-testid="create-profile-btn"
          type="button"
          className="h-9 w-9 flex-shrink-0 inline-flex items-center justify-center rounded-control bg-paper-3 border border-rule-2 text-ink-2 hover:text-ink hover:border-muted transition-colors"
          onClick={() => setShowCreateForm(true)}
          title="Create new profile"
          aria-label="Create new profile"
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">add</span>
        </button>
        {activeProfile && (
          <button
            data-testid="delete-profile-btn"
            type="button"
            className="h-9 w-9 flex-shrink-0 inline-flex items-center justify-center rounded-control bg-paper-3 border border-rule-2 text-ink-2 hover:text-bad hover:border-bad transition-colors"
            onClick={() => setShowDeleteConfirm(true)}
            title="Delete profile"
            aria-label="Delete profile"
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">delete</span>
          </button>
        )}
      </div>

      {activeProfile && (
        <div data-testid="profile-info" className="space-y-0.5 text-xs text-muted">
          <div className="flex items-baseline justify-between gap-2">
            <span data-testid="profile-name" className="font-medium text-ink-2 truncate">{activeProfile.name}</span>
            <span className="measured text-muted whitespace-nowrap flex-shrink-0">
              {mappingCount} mapping{mappingCount !== 1 ? 's' : ''}
            </span>
          </div>
          {activeProfile.description && (
            <p data-testid="profile-description" className="text-xs text-muted line-clamp-2">
              {activeProfile.description}
            </p>
          )}
        </div>
      )}

      {/* Create Profile Modal */}
      {showCreateForm && (
        <div
          data-testid="create-profile-modal-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim"
        >
          <div
            ref={createDialogRef}
            data-testid="create-profile-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-profile-heading"
            tabIndex={-1}
            className="w-full max-w-sm bg-paper-2 rounded-panel border border-rule-2 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-rule flex justify-between items-center">
              <h3 id="create-profile-heading" className="text-base font-medium text-ink">New profile</h3>
              <button
                type="button"
                aria-label="Close modal"
                className="h-8 w-8 inline-flex items-center justify-center rounded-control text-muted hover:text-ink transition-colors"
                onClick={() => setShowCreateForm(false)}
              >
                <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
              </button>
            </div>
            <form onSubmit={handleCreateProfile} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="profile-name" className="block text-xs font-medium text-muted">Profile name</label>
                <input
                  id="profile-name"
                  data-testid="profile-name-input"
                  type="text"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="My profile"
                  autoFocus
                  required
                  className="field-input"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="profile-description" className="block text-xs font-medium text-muted">Description (optional)</label>
                <textarea
                  id="profile-description"
                  data-testid="profile-description-input"
                  value={newProfileDescription}
                  onChange={(e) => setNewProfileDescription(e.target.value)}
                  placeholder="What is this profile for?"
                  rows={2}
                  className="field-input"
                />
              </div>
              {createError && <p role="alert" className="text-xs text-bad">{createError}</p>}
              <div className="flex gap-2 justify-end pt-1">
                <button
                  data-testid="profile-create-cancel"
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="h-9 px-4 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink hover:border-muted text-sm font-medium whitespace-nowrap transition-colors"
                >
                  Cancel
                </button>
                <button
                  data-testid="profile-create-submit"
                  type="submit"
                  className="h-9 px-4 rounded-control bg-accent text-accent-ink hover:opacity-90 active:opacity-80 text-sm font-medium whitespace-nowrap transition-opacity"
                >
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div
          data-testid="profile-delete-modal-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim"
        >
          <div
            ref={deleteDialogRef}
            data-testid="profile-delete-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-profile-heading"
            tabIndex={-1}
            className="w-full max-w-sm bg-paper-2 rounded-panel border border-rule-2 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-rule flex justify-between items-center">
              <h3 id="delete-profile-heading" className="text-base font-medium text-ink">Delete profile</h3>
              <button
                type="button"
                aria-label="Close modal"
                className="h-8 w-8 inline-flex items-center justify-center rounded-control text-muted hover:text-ink transition-colors"
                onClick={() => { setShowDeleteConfirm(false); setDeleteError(''); }}
              >
                <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="space-y-1 text-sm">
                <p className="text-ink-2">
                  Delete profile <span className="font-medium text-ink">“{activeProfile?.name}”</span>?
                </p>
                <p className="text-xs text-muted">
                  This deletes all {mappingCount} mapping{mappingCount !== 1 ? 's' : ''} and cannot be undone.
                </p>
              </div>
              {deleteError && <p role="alert" className="text-xs text-bad">{deleteError}</p>}
              <div className="flex gap-2 justify-end">
                <button
                  data-testid="profile-delete-cancel"
                  type="button"
                  onClick={() => { setShowDeleteConfirm(false); setDeleteError(''); }}
                  className="h-9 px-4 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink hover:border-muted text-sm font-medium whitespace-nowrap transition-colors"
                >
                  Cancel
                </button>
                <button
                  data-testid="profile-delete-confirm"
                  type="button"
                  onClick={handleDeleteProfile}
                  className="h-9 px-4 rounded-control bg-bad-soft text-bad border border-bad hover:opacity-90 text-sm font-medium whitespace-nowrap transition-opacity"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ProfileSelector;
