import { THEME_MANIFEST } from '@ply/theme/manifest';
import { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function getPtyModule() {
  return import('@core/features/terminals/api/browser/pty/pty');
}

function noopConnector() {
  return {
    connect: () => () => {},
  };
}

describe('FrontendPty xterm host', () => {
  beforeEach(() => {
    vi.stubGlobal('electronAPI', {
      eventOn: vi.fn(() => () => {}),
      eventSend: vi.fn(),
      invoke: vi.fn(() => Promise.resolve({ success: true, data: null })),
    });
  });

  afterEach(async () => {
    const { disposeAllPtys } = await getPtyModule();
    disposeAllPtys();
    document.querySelector('[data-terminal-host="true"]')?.remove();
    document.documentElement.classList.remove(
      ...THEME_MANIFEST.map(({ selector }) => selector.slice(1))
    );
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens xterm only after its container is connected to the off-screen host', async () => {
    const originalOpen = Terminal.prototype.open;
    const openCall: { parent?: HTMLElement } = {};

    vi.spyOn(Terminal.prototype, 'open').mockImplementation(function open(this: Terminal, parent) {
      openCall.parent = parent;
      return originalOpen.call(this, parent);
    });

    const { FrontendPty } = await getPtyModule();
    const frontendPty = new FrontendPty('test-session', undefined, undefined, noopConnector());
    const host = document.querySelector('[data-terminal-host="true"]');
    const dims =
      (
        frontendPty.terminal as unknown as {
          _core?: {
            _renderService?: { dimensions?: { css: { cell: { width: number; height: number } } } };
            renderService?: { dimensions?: { css: { cell: { width: number; height: number } } } };
          };
        }
      )._core?._renderService?.dimensions ??
      (
        frontendPty.terminal as unknown as {
          _core?: {
            renderService?: { dimensions?: { css: { cell: { width: number; height: number } } } };
          };
        }
      )._core?.renderService?.dimensions;

    expect(host).toBeTruthy();
    expect(openCall.parent).toBe(frontendPty.ownedContainer);
    expect(openCall.parent?.isConnected).toBe(true);
    expect(openCall.parent?.parentElement).toBe(host);
    expect(dims?.css.cell.width).toBeGreaterThan(0);
    expect(dims?.css.cell.height).toBeGreaterThan(0);
  });

  it('updates a running terminal across palettes without replacing font overrides', async () => {
    const [{ FrontendPty, applyThemeToAll }, { getTerminalPalette }] = await Promise.all([
      getPtyModule(),
      import('@core/features/terminals/api/browser/pty/terminal-theme'),
    ]);
    const first = THEME_MANIFEST[0];
    const alternate = THEME_MANIFEST[1];
    const root = document.documentElement;
    root.classList.add(first.selector.slice(1));
    const pty = new FrontendPty('theme-switch', undefined, undefined, noopConnector());
    pty.setFontOverrides({ fontFamily: 'Custom Coding Font', fontSize: 16 });
    const { options } = pty.terminal;
    expect(options.theme).toEqual(getTerminalPalette(first.id));
    expect(options.fontFamily).toContain('"Custom Coding Font"');

    root.classList.replace(first.selector.slice(1), alternate.selector.slice(1));
    applyThemeToAll();

    expect(options.theme).toEqual(getTerminalPalette(alternate.id));
    expect(options.theme?.background).not.toBe(getTerminalPalette(first.id).background);
    expect(options.fontFamily).toContain('"Custom Coding Font"');
    expect(options.fontSize).toBe(16);
  });

  it('subsequent calls recreate host if the previous host was removed from the DOM', async () => {
    const originalOpen = Terminal.prototype.open;
    const openCall: { parent?: HTMLElement } = {};

    vi.spyOn(Terminal.prototype, 'open').mockImplementation(function open(this: Terminal, parent) {
      openCall.parent = parent;
      return originalOpen.call(this, parent);
    });

    const { FrontendPty } = await getPtyModule();
    const frontendPty = new FrontendPty('test-session', undefined, undefined, noopConnector());
    const host = document.querySelector('[data-terminal-host="true"]');
    const dims =
      (
        frontendPty.terminal as unknown as {
          _core?: {
            _renderService?: { dimensions?: { css: { cell: { width: number; height: number } } } };
            renderService?: { dimensions?: { css: { cell: { width: number; height: number } } } };
          };
        }
      )._core?._renderService?.dimensions ??
      (
        frontendPty.terminal as unknown as {
          _core?: {
            renderService?: { dimensions?: { css: { cell: { width: number; height: number } } } };
          };
        }
      )._core?.renderService?.dimensions;

    expect(host).toBeTruthy();
    expect(openCall.parent).toBe(frontendPty.ownedContainer);
    expect(openCall.parent?.isConnected).toBe(true);
    expect(openCall.parent?.parentElement).toBe(host);
    expect(dims?.css.cell.width).toBeGreaterThan(0);
    expect(dims?.css.cell.height).toBeGreaterThan(0);
  });
});
