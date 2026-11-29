import { and, desc, eq } from 'drizzle-orm';
import type { AppDb, DrizzleTx } from '@core/services/app-db/node/db';
import { requirements } from '@core/services/app-db/node/schema';
import type { ProjectRequirement } from '../api/model';

type Db = AppDb | DrizzleTx;

function deserialize(row: typeof requirements.$inferSelect): ProjectRequirement | undefined {
  if (!row.definition) return undefined;
  const { version: _version, ...definition } = row.definition;
  return { id: row.id, projectId: row.projectId, ...definition };
}

export function listRequirements(db: Db, projectId?: string): ProjectRequirement[] {
  return db
    .select()
    .from(requirements)
    .where(projectId === undefined ? undefined : eq(requirements.projectId, projectId))
    .orderBy(desc(requirements.createdAt), requirements.id)
    .all()
    .flatMap((row) => {
      const requirement = deserialize(row);
      return requirement ? [requirement] : [];
    });
}

export function getRequirement(
  db: Db,
  projectId: string,
  id: string
): ProjectRequirement | undefined {
  const row = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.projectId, projectId), eq(requirements.id, id)))
    .get();
  return row && deserialize(row);
}

export function insertRequirement(db: Db, requirement: ProjectRequirement): void {
  const { id, projectId, ...definition } = requirement;
  db.insert(requirements)
    .values({ id, projectId, createdAt: Date.now(), definition: { version: '1', ...definition } })
    .run();
}

export function updateRequirement(db: Db, requirement: ProjectRequirement): void {
  const { id, projectId, ...definition } = requirement;
  if (
    db
      .update(requirements)
      .set({ definition: { version: '1', ...definition } })
      .where(and(eq(requirements.projectId, projectId), eq(requirements.id, id)))
      .run().changes !== 1
  ) {
    throw new Error('需求不存在或已删除。');
  }
}

export function deleteRequirement(db: Db, projectId: string, id: string): boolean {
  return (
    db
      .delete(requirements)
      .where(and(eq(requirements.projectId, projectId), eq(requirements.id, id)))
      .run().changes === 1
  );
}
