import { remote, type RemoteModel } from '@ply/wire/state';
import { useRemoteModelState } from '@core/primitives/wire/browser/use-remote-model-state';
import { skillsContract } from '../api';
import { getSkillsClient } from './client';

let skillHubRemotePromise: Promise<RemoteModel<typeof skillsContract.skillHub>> | undefined;

export function useSkillHubLiveModel() {
  return useRemoteModelState(skillsContract.skillHub, getSkillHubRemote, undefined, 'state');
}

function getSkillHubRemote(): Promise<RemoteModel<typeof skillsContract.skillHub>> {
  skillHubRemotePromise ??= getSkillsClient()
    .then((client) => remote(skillsContract.skillHub, client.skillHub, { lingerMs: 15_000 }))
    .catch((error: unknown) => {
      skillHubRemotePromise = undefined;
      throw error;
    });
  return skillHubRemotePromise;
}
