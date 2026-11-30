import { join } from 'node:path';
import { SKILL_HUB_CACHE_DIRNAME } from '@ply/builtin-skills';
import type { Scope } from '@ply/shared/concurrency';
import type { Controller } from '@ply/wire/rpc';
import { app } from 'electron';
import { registerSkillHubContext } from '@core/features/skills/api/node/skill-hub-context';
import { createSkillHubService } from '@core/features/skills/node/skill-hub-service';
import {
  desktopNodeControllers,
  type DesktopControllerContext,
} from '@core/manifests/node/controllers';
import { desktopDomainContracts } from '@core/manifests/shared/domain-contracts';
import type { DesktopRuntimes } from '@main/gateway/desktop-runtimes';
import { appScope } from '../../core/app-scope';
import { createDesktopWireOptions } from '../wiring';
import type { DatabaseBundle } from './database';
import type { ServicesBundle } from './services';

export type ControllersBundle = {
  readonly controllers: Record<string, Controller>;
  readonly scope: Scope;
};

export async function bootControllers(
  database: DatabaseBundle,
  runtimes: DesktopRuntimes,
  services: ServicesBundle
): Promise<ControllersBundle> {
  if (import.meta.env.DEV) assertDomainKeyParity();
  const options = createDesktopWireOptions(database, services, runtimes);
  const scope = appScope.child('desktop-controllers');
  try {
    const skillHub = createSkillHubService({
      directory: join(app.getPath('userData'), SKILL_HUB_CACHE_DIRNAME),
    });
    scope.add(() => skillHub.dispose());
    scope.add(registerSkillHubContext(() => skillHub.current().skills));
    const entries = await Promise.all(
      Object.entries(desktopNodeControllers).map(async ([domain, contribution]) => {
        const controllerScope = scope.child(`controller:${domain}`);
        const context: DesktopControllerContext = {
          ...options,
          runtimes: runtimes.broker,
          scope: controllerScope,
          skillHub,
        };
        const controller = await contribution.create(context);
        if (controller.dispose) controllerScope.add(() => controller.dispose?.());
        return [domain, controller] as const;
      })
    );
    skillHub.start();
    return { controllers: Object.fromEntries(entries), scope };
  } catch (error) {
    await scope.dispose(error);
    throw error;
  }
}

function assertDomainKeyParity(): void {
  const contractDomains = Object.keys(desktopDomainContracts).sort();
  const controllerDomains = Object.keys(desktopNodeControllers).sort();
  if (
    contractDomains.length === controllerDomains.length &&
    contractDomains.every((domain, index) => domain === controllerDomains[index])
  ) {
    return;
  }

  const contractSet = new Set(contractDomains);
  const controllerSet = new Set(controllerDomains);
  const missingControllers = contractDomains.filter((domain) => !controllerSet.has(domain));
  const unknownControllers = controllerDomains.filter((domain) => !contractSet.has(domain));
  throw new Error(
    `Desktop Wire domain mismatch: missing controllers [${missingControllers.join(
      ', '
    )}], unknown controllers [${unknownControllers.join(', ')}]`
  );
}
