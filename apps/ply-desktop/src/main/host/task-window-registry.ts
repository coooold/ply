import type { TaskWindowTarget } from '@core/primitives/desktop-host/api/task-window';

interface TaskWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  destroy(): void;
  once(event: 'closed', listener: () => void): void;
}

interface TaskWindowRegistryDependencies<W extends TaskWindow> {
  create(): W;
  load(window: W, target: TaskWindowTarget): Promise<void>;
}

/** Windows own views only. This registry never acquires or stops sessions. */
export function createTaskWindowRegistry<W extends TaskWindow>({
  create,
  load,
}: TaskWindowRegistryDependencies<W>) {
  const windows = new Map<string, { window: W; ready: Promise<void> }>();

  return {
    async open(target: TaskWindowTarget): Promise<void> {
      const key = JSON.stringify([target.projectId, target.taskId]);
      let entry = windows.get(key);
      if (!entry || entry.window.isDestroyed()) {
        const window = create();
        const ready = Promise.resolve().then(() => load(window, target));
        const created = { window, ready };
        window.once('closed', () => {
          if (windows.get(key) === created) windows.delete(key);
        });
        windows.set(key, created);
        entry = created;
      }

      const { window, ready } = entry;
      try {
        await ready;
      } catch (error) {
        if (!window.isDestroyed()) window.destroy();
        throw error;
      }
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    },
  };
}
