import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createTaskWindowRegistry } from './task-window-registry';

const target = { projectId: 'project', taskId: 'task', conversationId: 'conversation' };

class TestWindow extends EventEmitter {
  destroyed = false;
  minimized = false;
  isDestroyed = () => this.destroyed;
  isMinimized = () => this.minimized;
  restore = vi.fn(() => (this.minimized = false));
  show = vi.fn();
  focus = vi.fn();
  destroy = vi.fn(() => {
    this.destroyed = true;
    this.emit('closed');
  });
}

describe('task window registry', () => {
  it('opens once for concurrent clicks and focuses an existing minimized window', async () => {
    let finishLoad!: () => void;
    const loading = new Promise<void>((resolve) => (finishLoad = resolve));
    const window = new TestWindow();
    const create = vi.fn(() => window);
    const load = vi.fn(() => loading);
    const registry = createTaskWindowRegistry({ create, load });

    const first = registry.open(target);
    const second = registry.open(target);
    expect(create).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
    finishLoad();
    await Promise.all([first, second]);
    expect(load).toHaveBeenCalledExactlyOnceWith(window, target);

    window.minimized = true;
    await registry.open(target);
    expect(create).toHaveBeenCalledTimes(1);
    expect(window.restore).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalled();
  });

  it('isolates simultaneous tasks and recreates the view after close', async () => {
    const create = vi.fn(() => new TestWindow());
    const load = vi.fn(async () => {});
    const registry = createTaskWindowRegistry({ create, load });

    await Promise.all([registry.open(target), registry.open({ ...target, taskId: 'other' })]);
    expect(create).toHaveBeenCalledTimes(2);
    const first = create.mock.results[0].value;
    const other = create.mock.results[1].value;
    first.destroy();
    await registry.open(target);

    expect(create).toHaveBeenCalledTimes(3);
    expect(other.isDestroyed()).toBe(false);
    expect(load).toHaveBeenLastCalledWith(create.mock.results[2].value, target);
  });

  it('does not cache a broken renderer load', async () => {
    const create = vi.fn(() => new TestWindow());
    const load = vi.fn(async () => {}).mockRejectedValueOnce(new Error('renderer unavailable'));
    const registry = createTaskWindowRegistry({ create, load });

    await expect(registry.open(target)).rejects.toThrow('renderer unavailable');
    expect(create.mock.results[0].value.isDestroyed()).toBe(true);
    await registry.open(target);
    expect(create.mock.results[1].value.focus).toHaveBeenCalled();
  });
});
