/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FloatingAgentComposer } from './floating-agent-composer';

afterEach(cleanup);

describe('FloatingAgentComposer', () => {
  it('forwards input and sends a non-blank value by Enter or click, preserving Shift+Enter', () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    const inputState = { value: '  补充第一条\n和第二条  ', onSend, onChange };
    const { getByRole, rerender } = render(
      <FloatingAgentComposer {...inputState} label="补充澄清" />
    );
    const input = getByRole('textbox', { name: '补充澄清' });

    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '下一段' } });
    expect(onChange).toHaveBeenCalledWith('下一段');
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(onSend).toHaveBeenCalledExactlyOnceWith('补充第一条\n和第二条');
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.click(getByRole('button', { name: '发送' }));
    expect(onSend).toHaveBeenCalledTimes(2);

    rerender(<FloatingAgentComposer {...inputState} value="   " label="补充澄清" />);
    expect(getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('does not send on the Enter that commits a Chinese IME selection', () => {
    const onSend = vi.fn();
    const { getByRole } = render(
      <FloatingAgentComposer value="补充业务范围" onChange={() => {}} onSend={onSend} />
    );
    const input = getByRole('textbox');

    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    fireEvent.compositionEnd(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledExactlyOnceWith('补充业务范围');
  });

  it('keeps Enter for newlines and sends with Shift+Enter in multiline mode', () => {
    const onSend = vi.fn();
    const { getByRole } = render(
      <FloatingAgentComposer
        multiline={{ sendShortcut: null, newlineHint: 'Enter 换行' }}
        value={'第一行\n第二行'}
        onChange={() => {}}
        onSend={onSend}
      />
    );
    const input = getByRole('textbox');

    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
    fireEvent.compositionEnd(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true, keyCode: 229 })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true, repeat: true })).toBe(false);
    expect(onSend).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(false);
    expect(onSend).toHaveBeenCalledExactlyOnceWith('第一行\n第二行');
  });

  it('presents running and stopped activity in one status bar below the editor', () => {
    const props = {
      multiline: { sendShortcut: null, newlineHint: 'Enter 换行' },
      progress: { provider: 'codex' as const },
      value: '',
      onChange: () => {},
      onSend: () => {},
    };
    const { getByRole, rerender } = render(<FloatingAgentComposer {...props} />);
    const input = getByRole('textbox');
    const status = getByRole('status');
    expect(input.parentElement?.nextElementSibling).toBe(status);
    expect(status.textContent).toBe('');

    rerender(<FloatingAgentComposer {...props} running activity="正在生成需求文档…" />);
    expect(getByRole('status')).toBe(status);
    expect(status.textContent).toContain('Codex');
    expect(status.textContent).toContain('正在生成需求文档…');
    expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(input.getAttribute('aria-describedby')).toBe(status.id);

    rerender(<FloatingAgentComposer {...props} activity="已中断本轮生成。" />);
    expect(getByRole('status')).toBe(status);
    expect(status.textContent).toContain('已中断本轮生成。');
    expect(status.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(status.id);
  });

  it('only handles the opt-in Escape shortcut inside an active composer outside IME composition', () => {
    const onInterrupt = vi.fn();
    const props = {
      onInterrupt,
      onChange: () => {},
      onSend: () => {},
      value: '',
      interruptLabel: '停止',
      escapeInterruptShortcut: <kbd>Esc</kbd>,
    };
    const { getByRole, rerender } = render(<FloatingAgentComposer {...props} running />);
    const input = getByRole('textbox');
    const stop = getByRole('button', { name: '停止' });

    expect(stop.textContent).toContain('Esc');
    expect(stop.getAttribute('aria-keyshortcuts')).toBe('Escape');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(true);
    fireEvent.compositionEnd(input);
    expect(fireEvent.keyDown(input, { key: 'Escape', isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })).toBe(true);
    fireEvent.keyDown(input, { key: 'Escape', repeat: true });
    fireEvent.keyDown(input, { key: 'Escape', shiftKey: true });
    expect(onInterrupt).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false);
    expect(onInterrupt).toHaveBeenCalledOnce();
    rerender(<FloatingAgentComposer {...props} running disabled />);
    fireEvent.keyDown(input, { key: 'Escape' });
    rerender(<FloatingAgentComposer {...props} />);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onInterrupt).toHaveBeenCalledOnce();
  });

  it('updates one live-status region and allows interrupt and finish without sending during a run', () => {
    const onSend = vi.fn();
    const onInterrupt = vi.fn();
    const onFinish = vi.fn();
    const values = {
      value: '下一条澄清',
      onChange: () => {},
      onSend,
      onInterrupt,
      onFinish,
      finishLabel: '结束澄清',
    };
    const { getByRole, queryByRole, rerender } = render(
      <FloatingAgentComposer {...values} activity="已生成首稿" />
    );
    const status = getByRole('status');
    const input = getByRole('textbox');
    expect(status.textContent).toBe('已生成首稿');
    expect(queryByRole('button', { name: '中断' })).toBeNull();
    expect(input.hasAttribute('readonly')).toBe(false);

    rerender(<FloatingAgentComposer {...values} running activity="正在更新验收标准" />);
    expect(getByRole('status')).toBe(status);
    expect(status.textContent).toBe('正在更新验收标准');
    expect(input.getAttribute('aria-describedby')).toBe(status.id);
    expect(input.hasAttribute('readonly')).toBe(true);
    expect(queryByRole('button', { name: '发送' })).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(getByRole('button', { name: '中断' }));
    fireEvent.click(getByRole('button', { name: '结束澄清' }));
    expect(onSend).not.toHaveBeenCalled();
    expect(onInterrupt).toHaveBeenCalledOnce();
    expect(onFinish).toHaveBeenCalledOnce();

    input.focus();
    rerender(<FloatingAgentComposer {...values} running disabled />);
    expect(input.hasAttribute('readonly')).toBe(true);
    expect(input.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(getByRole('button', { name: '中断' }).hasAttribute('disabled')).toBe(true);
    expect(getByRole('button', { name: '结束澄清' }).hasAttribute('disabled')).toBe(true);
    expect(status.textContent).toBe('Agent 正在处理…');

    rerender(<FloatingAgentComposer {...values} inputReadOnly />);
    expect(input.hasAttribute('readonly')).toBe(true);
    expect(getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
    expect(getByRole('button', { name: '结束澄清' }).hasAttribute('disabled')).toBe(false);
    expect(status.textContent).toBe('');
    expect(queryByRole('button', { name: '中断' })).toBeNull();
  });
});
