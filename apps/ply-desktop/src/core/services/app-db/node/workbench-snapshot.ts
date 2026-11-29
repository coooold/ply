import { defineVersionedSchema } from '@ply/core/primitives/versioned-schema/api';
import { z } from 'zod';

export const workbenchSnapshot = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), value: z.json() }))
  .build();

export const workbenchModules = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), paths: z.array(z.string()) }))
  .build();
