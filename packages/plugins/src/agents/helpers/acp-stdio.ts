import { Readable, Writable } from 'node:stream';
import { ClientSideConnection, ndJsonStream } from '@agentclientprotocol/sdk';
import type {
  AcpAgentApi,
  AcpClientFactory,
  AcpProcessIo,
} from '@ply/core/services/agent-plugins/api/plugins';

export function connectStdioAcp(io: AcpProcessIo, toClient: AcpClientFactory): AcpAgentApi {
  const stream = ndJsonStream(
    Writable.toWeb(io.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(io.stdout) as unknown as ReadableStream<Uint8Array>
  );
  return new ClientSideConnection((agent) => toClient(agent as never), stream);
}
