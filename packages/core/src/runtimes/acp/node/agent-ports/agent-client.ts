import type {
  Client,
  CreateElicitationResponse,
  CreateTerminalRequest,
  CreateTerminalResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  ReadTextFileRequest,
  ReadTextFileResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse,
  WriteTextFileRequest,
  WriteTextFileResponse,
} from '@agentclientprotocol/sdk';
import type { NormalizedEvent } from '#runtimes/acp/api';
import type { AcpConnectionContext } from '#runtimes/acp/node/connection/source';
import type { SessionFormRequest } from '#runtimes/acp/node/session/input-request-broker';
import type { FsPort } from './fs-port';
import type { TerminalPort } from './terminal-port';

export interface InboundRouter {
  onSessionUpdate(
    connection: AcpConnectionContext,
    params: SessionNotification,
    event: NormalizedEvent
  ): void;
  onPermissionRequest(
    connection: AcpConnectionContext,
    params: RequestPermissionRequest
  ): Promise<RequestPermissionResponse>;
  onInputRequest(
    connection: AcpConnectionContext,
    params: SessionFormRequest
  ): Promise<CreateElicitationResponse>;
  onCreateTerminal(
    connection: AcpConnectionContext,
    params: CreateTerminalRequest
  ): Promise<CreateTerminalResponse>;
}

export interface AgentPorts {
  fs: FsPort;
  terminals: TerminalPort;
}

export function buildAgentClient(
  connection: AcpConnectionContext,
  router: InboundRouter,
  ports: AgentPorts
): Client {
  const requireHostAccess = () => {
    if (connection.restrictedClient)
      throw new Error('Host filesystem and terminal are disabled for this ACP session');
  };
  return {
    sessionUpdate: async (params: SessionNotification): Promise<void> => {
      router.onSessionUpdate(connection, params, connection.normalize(params.update));
    },

    requestPermission: (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
      if (connection.restrictedClient)
        return Promise.resolve({ outcome: { outcome: 'cancelled' } });
      return router.onPermissionRequest(connection, params);
    },

    unstable_createElicitation: (params) => {
      // This client supports session-bound forms, not external URLs or pre-session auth forms.
      if (params.mode !== 'form' || !('sessionId' in params)) return { action: 'cancel' };
      return router.onInputRequest(connection, params);
    },

    readTextFile: async (params: ReadTextFileRequest): Promise<ReadTextFileResponse> => {
      requireHostAccess();
      return ports.fs.readTextFile(params);
    },

    writeTextFile: async (params: WriteTextFileRequest): Promise<WriteTextFileResponse> => {
      requireHostAccess();
      return ports.fs.writeTextFile(params);
    },

    createTerminal: async (params: CreateTerminalRequest): Promise<CreateTerminalResponse> => {
      requireHostAccess();
      return router.onCreateTerminal(connection, params);
    },

    terminalOutput: async (params: TerminalOutputRequest): Promise<TerminalOutputResponse> => {
      requireHostAccess();
      return ports.terminals.terminalOutput(params);
    },

    waitForTerminalExit: async (
      params: WaitForTerminalExitRequest
    ): Promise<WaitForTerminalExitResponse> => {
      requireHostAccess();
      return ports.terminals.waitForTerminalExit(params);
    },

    killTerminal: async (params: KillTerminalRequest): Promise<KillTerminalResponse> => {
      requireHostAccess();
      return ports.terminals.killTerminal(params);
    },

    releaseTerminal: async (params: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse> => {
      requireHostAccess();
      return ports.terminals.releaseTerminal(params);
    },
  };
}
