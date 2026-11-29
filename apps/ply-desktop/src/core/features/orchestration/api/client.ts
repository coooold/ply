import type { ContractClient } from '@ply/wire/rpc';
import { domainClient } from '@core/primitives/wire/browser/connection';
import { orchestrationContract, orchestrationDomain } from './contract';
export type OrchestrationClient = ContractClient<typeof orchestrationContract>;
export function getOrchestrationClient(): Promise<OrchestrationClient> {
  return domainClient<OrchestrationClient>(orchestrationDomain, orchestrationContract);
}
