import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { getOrchestrationClient } from '../../api/client';

export function projectRequirementsKey(projectId: string) {
  return ['orchestration', projectId] as const;
}

/** Keep the independent requirements view fresh without asking Git to scan worktrees. */
export function useProjectRequirements(projectId: string) {
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: projectRequirementsKey(projectId),
    queryFn: async () => (await getOrchestrationClient()).load({ projectId }),
    retry: false,
  });

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const refresh = () => {
      if (!disposed) {
        void cache.invalidateQueries({ queryKey: projectRequirementsKey(projectId), exact: true });
      }
    };
    void getOrchestrationClient()
      .then((client) => client.events.subscribe(projectId, { onEvent: refresh, onGap: refresh }))
      .then((unsubscribe) => {
        if (disposed) unsubscribe();
        else {
          stop = unsubscribe;
          refresh();
        }
      })
      .catch(() => {
        // If disconnected, the query retains its result and can be retried.
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [cache, projectId]);

  return query;
}
