import { and, eq } from 'drizzle-orm';
import { conversationRegistryTable as conversations } from '@core/features/conversations/api/node/registry';
import type { ConversationProvider } from '@core/features/conversations/api/node/types';
import type { AppDb } from '@core/services/app-db/node/db';
import type { TuiAgentsRuntimeClient } from '@core/services/runtime-broker/api/clients';

export class TuiConversationProvider implements ConversationProvider {
  constructor(
    private readonly db: AppDb,
    private readonly taskId: string,
    private readonly tuiAgents: Pick<TuiAgentsRuntimeClient, 'stop'>
  ) {}

  async destroyAll(): Promise<void> {
    const rows = await this.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.taskId, this.taskId), eq(conversations.type, 'pty')));
    await Promise.all(rows.map(({ id }) => this.tuiAgents.stop({ conversationId: id })));
  }
}
