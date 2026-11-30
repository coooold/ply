import { createController, type Controller } from '@ply/wire/rpc';
import { skillsContract } from '../api';
import type { SkillHubService } from './skill-hub-service';

export type CreateSkillsWireControllerOptions = Readonly<{
  skillHub: SkillHubService;
}>;

export function createSkillsWireController(options: CreateSkillsWireControllerOptions): Controller {
  return createController(skillsContract, {
    skillHub: options.skillHub.live,
    configureSkillHub: ({ url }) => options.skillHub.configure(url),
    updateSkillHub: () => options.skillHub.update(),
  });
}
