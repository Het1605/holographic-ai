import { useRef, useState, type ChangeEvent } from 'react';
import { Loader2, RotateCcw, SlidersHorizontal, Upload, UserCheck, X } from 'lucide-react';
import { useHoloStore } from '@/store/holoStore';
import { AVATAR_CATALOG, HOLO_TINT_PRESETS, type AvatarModelEntry } from './avatarCatalog';
import { VrmLoaderService } from './VrmLoaderService';

function formatBytesToMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Compact M2 Avatar Switcher, Custom VRM Importer, and Holographic Appearance panel.
 * Supports switching between bundled sample avatars (Aria, Rei) and local custom VRM 0.x/1.0 files.
 */
export function AvatarControlPanel() {
  const [open, setOpen] = useState(true);
  const [validatingFile, setValidatingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const customAvatars = useHoloStore((s) => s.customAvatars);
  const avatarAppearance = useHoloStore((s) => s.avatarAppearance);
  const avatarLoading = useHoloStore((s) => s.avatarLoading);
  const avatarLoadProgress = useHoloStore((s) => s.avatarLoadProgress);
  const avatarError = useHoloStore((s) => s.avatarError);
  const loadedAvatarInfo = useHoloStore((s) => s.loadedAvatarInfo);
  const updateAvatarAppearance = useHoloStore((s) => s.updateAvatarAppearance);
  const resetAvatarAppearance = useHoloStore((s) => s.resetAvatarAppearance);
  const addCustomAvatar = useHoloStore((s) => s.addCustomAvatar);
  const removeCustomAvatar = useHoloStore((s) => s.removeCustomAvatar);
  const clearAvatarError = useHoloStore((s) => s.clearAvatarError);
  const setAvatarLoadState = useHoloStore((s) => s.setAvatarLoadState);

  const allAvatars: AvatarModelEntry[] = [...AVATAR_CATALOG, ...customAvatars];
  const activeEntry =
    allAvatars.find((a) => a.id === avatarAppearance.selectedAvatarId) ?? AVATAR_CATALOG[0];

  async function handleCustomVrmChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    // Reset input value so the same file can be re-imported after edits
    event.target.value = '';
    if (!file) return;

    setValidatingFile(true);
    clearAvatarError();

    try {
      const validated = await VrmLoaderService.validateVrmFile(file);
      const objectUrl = URL.createObjectURL(file);
      const customEntry: AvatarModelEntry = {
        id: `custom-${Date.now()}`,
        name: validated.displayName,
        vrmVersion: validated.specVersion === '0' ? '0.x' : '1.0',
        modelUrl: objectUrl,
        author: validated.author,
        licenseLabel: `Local Custom Import (${formatBytesToMb(file.size)})`,
        description: 'User-imported local VRM character.',
        source: 'custom',
        fileSizeLabel: formatBytesToMb(file.size),
      };
      addCustomAvatar(customEntry);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Invalid or incompatible VRM file.';
      setAvatarLoadState({ loading: false, error: message });
    } finally {
      setValidatingFile(false);
    }
  }

  const isBusy = validatingFile || avatarLoading;

  return (
    <aside className="pointer-events-auto flex max-h-full flex-col self-start">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex shrink-0 items-center gap-2 rounded-xl border border-cyan-400/30 bg-[#061224]/70 px-3.5 py-2 font-mono text-xs tracking-wider text-cyan-200 backdrop-blur-md transition hover:border-cyan-300/60 hover:text-cyan-50"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-400" />
        <span>AVATAR & HOLO</span>
      </button>

      {open && (
        <div className="mt-2.5 min-h-0 w-72 overflow-y-auto rounded-xl border border-cyan-400/25 bg-[#061224]/75 p-4 text-xs text-cyan-100 shadow-[0_0_24px_rgba(0,240,255,0.08)] backdrop-blur-md">
          {/* Avatar Switcher */}
          <div className="mb-3">
            <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] uppercase tracking-wider text-cyan-300/80">
              <span>VRM Character</span>
              {loadedAvatarInfo && !isBusy && (
                <span
                  className="inline-flex items-center gap-1 text-cyan-300"
                  title={`Humanoid: ${loadedAvatarInfo.hasHumanoid ? 'Yes' : 'No'} | M3 Expressions: ${loadedAvatarInfo.expressionCount}`}
                >
                  <UserCheck className="h-3 w-3" />
                  VRM {loadedAvatarInfo.specVersion}.x
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {allAvatars.map((item) => {
                const selected = item.id === avatarAppearance.selectedAvatarId;
                const isCustom = item.source === 'custom';
                return (
                  <div key={item.id} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        clearAvatarError();
                        updateAvatarAppearance({ selectedAvatarId: item.id });
                      }}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left font-mono text-[11px] transition ${
                        selected
                          ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50 shadow-[0_0_12px_rgba(0,240,255,0.2)]'
                          : 'border-cyan-400/20 bg-[#040c1a]/60 text-cyan-200/75 hover:border-cyan-400/45'
                      }`}
                    >
                      <div className={`truncate font-semibold ${isCustom ? 'pr-4' : ''}`}>
                        {item.name}
                      </div>
                      <div className="truncate text-[10px] text-cyan-300/60">
                        {isCustom ? `Custom · ${item.vrmVersion}` : item.author}
                      </div>
                    </button>

                    {isCustom && (
                      <button
                        type="button"
                        aria-label={`Remove ${item.name}`}
                        title="Remove custom avatar"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeCustomAvatar(item.id);
                        }}
                        className="absolute right-1.5 top-1.5 rounded p-0.5 text-cyan-300/60 transition hover:bg-cyan-400/20 hover:text-cyan-50"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Custom VRM Upload */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".vrm"
              onChange={handleCustomVrmChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={isBusy}
              onClick={() => fileInputRef.current?.click()}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-cyan-400/40 bg-cyan-950/20 py-1.5 font-mono text-[11px] text-cyan-200 transition hover:border-cyan-300 hover:bg-cyan-400/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
              ) : (
                <Upload className="h-3.5 w-3.5 text-cyan-400" />
              )}
              <span>{isBusy ? 'Importing VRM...' : 'Load Custom .VRM File'}</span>
            </button>

            <p className="mt-1.5 truncate text-[10px] text-cyan-300/60" title={activeEntry.licenseLabel}>
              {activeEntry.licenseLabel}
            </p>
          </div>

          {isBusy && (
            <div className="mb-3 flex items-center gap-2 rounded-lg border border-cyan-400/25 bg-cyan-950/35 px-2.5 py-1.5 font-mono text-[11px] text-cyan-200">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" />
              <span>
                {validatingFile
                  ? 'Validating VRM header...'
                  : `Loading VRM model... ${avatarLoadProgress}%`}
              </span>
            </div>
          )}

          {avatarError && (
            <div className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-rose-400/40 bg-rose-950/40 px-2.5 py-1.5 font-mono text-[11px] text-rose-200">
              <span className="break-words">{avatarError}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={clearAvatarError}
                className="shrink-0 rounded p-0.5 text-rose-200/70 hover:text-rose-50"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Holographic Sliders */}
          <div className="space-y-2.5 border-t border-cyan-400/15 pt-3">
            <label className="block">
              <div className="mb-1 flex justify-between font-mono text-[11px] text-cyan-200/90">
                <span>Holo Opacity</span>
                <span>{Math.round(avatarAppearance.holoOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.35}
                max={1}
                step={0.01}
                value={avatarAppearance.holoOpacity}
                onChange={(e) =>
                  updateAvatarAppearance({ holoOpacity: Number.parseFloat(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer accent-cyan-400"
              />
            </label>

            <label className="block">
              <div className="mb-1 flex justify-between font-mono text-[11px] text-cyan-200/90">
                <span>Rim Glow</span>
                <span>{avatarAppearance.rimIntensity.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={avatarAppearance.rimIntensity}
                onChange={(e) =>
                  updateAvatarAppearance({ rimIntensity: Number.parseFloat(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer accent-cyan-400"
              />
            </label>

            <label className="block">
              <div className="mb-1 flex justify-between font-mono text-[11px] text-cyan-200/90">
                <span>Scanlines</span>
                <span>{Math.round(avatarAppearance.scanlineIntensity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={avatarAppearance.scanlineIntensity}
                onChange={(e) =>
                  updateAvatarAppearance({ scanlineIntensity: Number.parseFloat(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer accent-cyan-400"
              />
            </label>
          </div>

          {/* Tint Selector */}
          <div className="mt-3 border-t border-cyan-400/15 pt-3">
            <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] text-cyan-200/90">
              <span>Hologram Tint</span>
              <input
                type="color"
                aria-label="Custom hologram tint"
                value={avatarAppearance.holoTintHex}
                onChange={(e) => updateAvatarAppearance({ holoTintHex: e.target.value })}
                className="h-5 w-7 cursor-pointer rounded border border-cyan-400/30 bg-transparent p-0"
              />
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {HOLO_TINT_PRESETS.map((preset) => {
                const active =
                  avatarAppearance.holoTintHex.toLowerCase() === preset.hex.toLowerCase();
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    title={preset.label}
                    onClick={() => updateAvatarAppearance({ holoTintHex: preset.hex })}
                    className={`h-6 rounded border transition ${
                      active ? 'scale-105 border-white' : 'border-cyan-400/25 opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: preset.hex }}
                  />
                );
              })}
            </div>
          </div>

          {/* Accessory & Material Customization Hooks */}
          <div className="mt-3 space-y-1.5 border-t border-cyan-400/15 pt-3 font-mono text-[11px]">
            <label className="flex cursor-pointer items-center justify-between">
              <span className="text-cyan-200/90">Hair Layer</span>
              <input
                type="checkbox"
                checked={avatarAppearance.accessories.hairVisible}
                onChange={(e) =>
                  updateAvatarAppearance({
                    accessories: {
                      ...avatarAppearance.accessories,
                      hairVisible: e.target.checked,
                    },
                  })
                }
                className="accent-cyan-400"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between">
              <span className="text-cyan-200/90">Outfit Holo Accent</span>
              <input
                type="checkbox"
                checked={avatarAppearance.accessories.outfitAccent}
                onChange={(e) =>
                  updateAvatarAppearance({
                    accessories: {
                      ...avatarAppearance.accessories,
                      outfitAccent: e.target.checked,
                    },
                  })
                }
                className="accent-cyan-400"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={resetAvatarAppearance}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-400/25 bg-[#040c1a]/70 py-1.5 font-mono text-[11px] text-cyan-200/85 transition hover:border-cyan-300/55 hover:text-cyan-50"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset Appearance</span>
          </button>
        </div>
      )}
    </aside>
  );
}
