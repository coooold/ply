import type { GeneralAgentTaskExecution } from '@core/primitives/agents/api/general-agent-task-execution';

export type GeneralAgentTaskInput = {
  execution: GeneralAgentTaskExecution;
  prompt: string;
  signal?: AbortSignal;
  onResponse?: (text: string) => void;
  /** Host-approved, workflow-specific capabilities; never supplied by a prompt or renderer. */
  research?: { mcpTools: string; currentMcpTools: string; requiresDocumentTool?: boolean };
};
export type GeneralAgentTaskRunner = (input: GeneralAgentTaskInput) => Promise<string>;

export class GeneralAgentTaskError extends Error {
  constructor(
    readonly code: 'SCOPE_DENIED' | 'INVALID_CONFIG' | 'AGENT_TASK_FAILED',
    message: string
  ) {
    super(message);
    this.name = 'GeneralAgentTaskError';
  }
}
