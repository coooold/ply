import type { TerminalShellId } from '@ply/core/primitives/terminal-shell/api';
import { getResolvedTheme } from '@ply/theme/resolved';
import { SettingsCard } from '@ply/ui/react/patterns';
import { Button, Combobox, SeparatedList, Select, Switch } from '@ply/ui/react/primitives';
import { ChevronsUpDownIcon, LoaderCircle, Minus, Plus } from 'lucide-react';
import React, { useCallback, useMemo, useState } from 'react';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { useInstalledFonts } from '@core/features/settings/browser/use-installed-fonts';
import {
  DEFAULT_TERMINAL_SHELL_AVAILABILITY,
  useTerminalShellAvailability,
} from '@core/features/terminals/api/browser/use-terminal-shell-availability';
import { TerminalShellOptionLabel } from '@core/features/terminals/contributions/browser/terminal-shell-option-label';
import { detectPlatformContext } from '@core/primitives/keybindings/api';
import { TERMINAL_FONT_SIZE_MAX, TERMINAL_FONT_SIZE_MIN } from '@core/primitives/terminals/api';
import { resolveThemeEntry } from '@core/primitives/theme/api/theme-selection';
import { useTheme } from '@core/primitives/theme/browser';
import { SettingRow } from './SettingRow';

type FontOption = {
  value: string;
  label: string;
};

type FontGroup = {
  value: 'popular' | 'installed';
  label: string;
  items: FontOption[];
};

const POPULAR_FONTS = [
  'Menlo',
  'SF Mono',
  'JetBrains Mono',
  'Fira Code',
  'Cascadia Code',
  'Iosevka',
  'Source Code Pro',
  'MesloLGS NF',
];

const DEFAULT_OPTION: FontOption = { value: '', label: '主题默认字体' };

const clampFontSize = (size: number) =>
  Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, size));

const isMac = detectPlatformContext().os === 'mac';

const TerminalSettingsCard: React.FC = () => {
  const {
    value: terminal,
    update,
    isLoading: loading,
    isSaving: saving,
  } = useAppSettingsKey('terminal');
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');
  const { fonts: installedFonts, isLoading: loadingFonts } = useInstalledFonts();
  const { data: localShellAvailability = DEFAULT_TERMINAL_SHELL_AVAILABILITY } =
    useTerminalShellAvailability();

  const { effectiveTheme } = useTheme();
  const { typography } = getResolvedTheme(resolveThemeEntry(effectiveTheme).id);
  const fontFamily = terminal?.fontFamily ?? '';
  const fontSize = terminal?.fontSize ?? typography.terminalSize;
  const autoCopyOnSelection = terminal?.autoCopyOnSelection ?? false;
  const macOptionIsMeta = terminal?.macOptionIsMeta ?? false;
  const defaultShell = terminal?.defaultShell ?? 'system';
  const selectedShell = useMemo(
    () =>
      localShellAvailability.find((entry) => entry.id === defaultShell) ?? {
        id: defaultShell,
        label: defaultShell === 'system' ? '正在加载…' : defaultShell,
        isSystemDefault: false,
        available: true,
      },
    [defaultShell, localShellAvailability]
  );

  const groups = useMemo<FontGroup[]>(() => {
    const popularSet = new Set(POPULAR_FONTS.map((f) => f.toLowerCase()));

    const installedSet = new Set(installedFonts.map((font) => font.toLowerCase()));
    const popularItems: FontOption[] = [DEFAULT_OPTION];
    for (const font of POPULAR_FONTS) {
      if (installedSet.has(font.toLowerCase())) {
        popularItems.push({ value: font, label: font });
      }
    }

    const installedItems: FontOption[] = [];
    for (const font of installedFonts) {
      const lower = font.toLowerCase();
      if (popularSet.has(lower)) continue;
      installedItems.push({ value: font, label: font });
    }

    return [
      { value: 'popular', label: '常用', items: popularItems },
      { value: 'installed', label: '已安装', items: installedItems },
    ];
  }, [installedFonts]);

  const visibleGroups = useMemo<FontGroup[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups.filter((group) => group.items.length > 0);
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => item.label.toLowerCase().includes(q)),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query]);

  const selectedOption = useMemo<FontOption | null>(() => {
    if (!fontFamily) return DEFAULT_OPTION;
    for (const group of groups) {
      const match = group.items.find((o) => o.value.toLowerCase() === fontFamily.toLowerCase());
      if (match) return match;
    }
    return { value: fontFamily, label: fontFamily };
  }, [fontFamily, groups]);

  const applyFont = useCallback(
    (next: string) => {
      const normalized = next.trim();
      update({ fontFamily: normalized });
      window.dispatchEvent(
        new CustomEvent('terminal-font-changed', { detail: { fontFamily: normalized } })
      );
    },
    [update]
  );

  const applyFontSize = useCallback(
    (next: number) => {
      const normalized = clampFontSize(next);
      update({ fontSize: normalized });
      window.dispatchEvent(
        new CustomEvent('terminal-font-changed', { detail: { fontSize: normalized } })
      );
    },
    [update]
  );

  const toggleAutoCopy = useCallback(
    (next: boolean) => {
      update({ autoCopyOnSelection: next });
      window.dispatchEvent(
        new CustomEvent('terminal-auto-copy-changed', { detail: { autoCopyOnSelection: next } })
      );
    },
    [update]
  );

  const toggleMacOptionIsMeta = useCallback(
    (next: boolean) => {
      update({ macOptionIsMeta: next });
      window.dispatchEvent(
        new CustomEvent('terminal-mac-option-is-meta-changed', {
          detail: { macOptionIsMeta: next },
        })
      );
    },
    [update]
  );

  const applyDefaultShell = useCallback(
    (next: TerminalShellId) => {
      update({ defaultShell: next });
    },
    [update]
  );

  return (
    <SettingsCard>
      <SeparatedList gap="1rem" direction="column">
        <SettingRow
          title="默认终端 Shell"
          description="用于新建终端。"
          control={
            <Select.Root
              value={defaultShell}
              onValueChange={(next) => applyDefaultShell(next as TerminalShellId)}
              disabled={loading || saving}
            >
              <Select.Trigger className="w-[183px] shrink-0 gap-2 [&>span]:line-clamp-none">
                <Select.Value>
                  <TerminalShellOptionLabel entry={selectedShell} showSystemBadge={false} />
                </Select.Value>
              </Select.Trigger>
              <Select.Content align="end" className="min-w-max">
                {localShellAvailability.map((entry) => (
                  <Select.Item
                    key={entry.id}
                    value={entry.id}
                    disabled={!entry.available}
                    title={entry.reason}
                  >
                    <TerminalShellOptionLabel entry={entry} />
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          }
        />
        <SettingRow
          title="终端字体"
          description="选择终端使用的字体。"
          control={
            <div className="w-[183px] flex-shrink-0">
              <Combobox.Root
                items={visibleGroups}
                value={selectedOption}
                onValueChange={(opt: FontOption | null) => {
                  if (opt) applyFont(opt.value);
                }}
                open={pickerOpen}
                onOpenChange={(open) => {
                  setPickerOpen(open);
                  if (!open) setQuery('');
                }}
                inputValue={query}
                onInputValueChange={(val: string, { reason }: { reason: string }) => {
                  if (reason !== 'item-press') setQuery(val);
                }}
                isItemEqualToValue={(a: FontOption, b: FontOption) => a.value === b.value}
                filter={null}
                autoHighlight
              >
                <Combobox.Trigger
                  render={
                    <button
                      type="button"
                      disabled={loading || saving}
                      className="flex h-9 w-full items-center justify-between rounded-md border border-border bg-transparent px-2.5 py-1 text-left text-sm font-normal outline-none disabled:opacity-50"
                    >
                      <Combobox.Value placeholder="默认（Menlo）" />
                      <ChevronsUpDownIcon className="ml-2 size-4 shrink-0 text-foreground-muted" />
                    </button>
                  }
                />
                <Combobox.Content>
                  <Combobox.Input
                    showTrigger={false}
                    placeholder="搜索自定义字体"
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      const typed = e.currentTarget.value.trim();
                      if (!typed) return;
                      e.preventDefault();
                      applyFont(typed);
                      setPickerOpen(false);
                    }}
                  />
                  <Combobox.List>
                    {(group: FontGroup) => (
                      <Combobox.Group key={group.value} items={group.items}>
                        <Combobox.Label>{group.label}</Combobox.Label>
                        <Combobox.Collection>
                          {(item: FontOption) => (
                            <Combobox.Item key={item.value || '__default__'} value={item}>
                              <span
                                style={{
                                  fontFamily: item.value
                                    ? `"${item.value}"`
                                    : typography.terminalFamily,
                                }}
                              >
                                {item.label}
                              </span>
                            </Combobox.Item>
                          )}
                        </Combobox.Collection>
                      </Combobox.Group>
                    )}
                  </Combobox.List>
                  {loadingFonts ? (
                    <div className="px-1 pb-1">
                      <div className="px-2 py-1.5 text-xs text-foreground-muted">已安装</div>
                      <div className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-foreground-muted">
                        <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
                        <span className="truncate">正在加载字体…</span>
                      </div>
                    </div>
                  ) : null}
                  <Combobox.Empty>未找到字体。</Combobox.Empty>
                </Combobox.Content>
              </Combobox.Root>
            </div>
          }
        />
        <SettingRow
          title="终端字号"
          description="调整终端和 CLI 智能体的字号。"
          control={
            <div className="flex h-9 w-[183px] flex-shrink-0 items-center justify-between rounded-md border border-border bg-background px-1 shadow-xs">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                icon
                disabled={loading || saving || fontSize <= TERMINAL_FONT_SIZE_MIN}
                onClick={() => applyFontSize(fontSize - 1)}
                aria-label="减小终端字号"
              >
                <Minus />
              </Button>
              <div className="flex min-w-14 items-baseline justify-center gap-1 text-sm text-foreground tabular-nums">
                <span>{fontSize}</span>
                <span className="text-muted-foreground text-xs">px</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                icon
                disabled={loading || saving || fontSize >= TERMINAL_FONT_SIZE_MAX}
                onClick={() => applyFontSize(fontSize + 1)}
                aria-label="增大终端字号"
              >
                <Plus />
              </Button>
            </div>
          }
        />
        <SettingRow
          title="自动复制所选文本"
          description="在终端选中文本时自动复制到剪贴板。"
          control={
            <Switch
              checked={autoCopyOnSelection}
              disabled={loading || saving}
              onCheckedChange={toggleAutoCopy}
            />
          }
        />
        {isMac ? (
          <SettingRow
            title="将 Option 键用作 Meta 键"
            description="在终端中将 Option 键视作 Meta 键。"
            control={
              <Switch
                checked={macOptionIsMeta}
                disabled={loading || saving}
                onCheckedChange={toggleMacOptionIsMeta}
              />
            }
          />
        ) : null}
      </SeparatedList>
    </SettingsCard>
  );
};

export default TerminalSettingsCard;
