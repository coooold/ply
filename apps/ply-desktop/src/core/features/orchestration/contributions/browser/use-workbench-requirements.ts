import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { getOrchestrationClient } from '../../api/client';
import { allRequirementsEventKey } from '../../api/contract';

export const workbenchRequirementsKey = ['workbench-requirements'] as const;

export function useWorkbenchRequirements(projectId?: string) {
  const cache = useQueryClient();
  const observationKey = projectId ?? allRequirementsEventKey;
  const query = useQuery({
    queryKey: [...workbenchRequirementsKey, { projectId }],
    queryFn: async () => (await getOrchestrationClient()).workbenchList({ projectId }),
    retry: false,
  });

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    const refresh = () => {
      if (!disposed)
        void cache.invalidateQueries({
          queryKey: [...workbenchRequirementsKey, { projectId }],
          exact: true,
        });
    };
    void getOrchestrationClient()
      .then((client) =>
        client.events.subscribe(observationKey, { onEvent: refresh, onGap: refresh })
      )
      .then((stop) => {
        if (disposed) stop();
        else {
          unsubscribe = stop;
          refresh();
        }
      })
      .catch(() => {
        // The request remains retryable independently of the event subscription.
      });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [cache, observationKey, projectId]);

  return query;
}

export const workbenchTemplatesKey = ['workbench-templates'] as const;

export function useWorkbenchTemplates() {
  return useQuery({
    queryKey: workbenchTemplatesKey,
    queryFn: async () => (await getOrchestrationClient()).workbenchTemplates({}),
    retry: false,
  });
}
