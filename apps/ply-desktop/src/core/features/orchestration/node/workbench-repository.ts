import { and, desc, eq, exists, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  liveWorkspaces,
  workspaceRegistryTable as workspaces,
} from '@core/features/workspaces/api/node/registry';
import type { AppDb, DrizzleTx } from '@core/services/app-db/node/db';
import {
  projects,
  requirements,
  workbenchProjects,
  workbenchRequirements,
  workbenchTemplates,
} from '@core/services/app-db/node/schema';
import { projectRequirementSchema, type ProjectRequirement } from '../api/model';
import { jsonSchema, type Json } from '../api/plugins/protocol';
import { getRequirement, updateRequirement } from './requirement-store';

type Db = AppDb | DrizzleTx;

export type WorkbenchDeliveryStrategy = 'independent-branch' | 'merge-to-target';
export type WorkbenchTemplateKey = { id: string; version: number };
export type WorkbenchProject = {
  projectId: string;
  repositoryId: string;
  baselineCommit: string;
  integrationBranch: string;
  targetBranch?: string;
  modules?: string[];
};
export type WorkbenchLegacyProject = {
  projectId: string;
  repositoryId: string | null;
  baselineCommit: null;
  integrationBranch: null;
};
export type WorkbenchTemplate<Definition = Json> = WorkbenchTemplateKey & {
  title: string;
  definition: Definition;
  createdAt: number;
};
export type CreateWorkbenchRequirement<State = Json> = {
  id: string;
  title: string;
  goal: string;
  projects: readonly WorkbenchProject[];
  strategy: WorkbenchDeliveryStrategy;
  template: WorkbenchTemplateKey;
  state: State;
};
export type WorkbenchRequirement<State = Json> = {
  id: string;
  title: string;
  goal: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
} & (
  | {
      kind: 'workflow';
      projects: WorkbenchProject[];
      strategy: WorkbenchDeliveryStrategy;
      template: WorkbenchTemplateKey;
      state: State;
    }
  | {
      kind: 'legacy';
      projects: WorkbenchLegacyProject[];
      strategy: null;
      template: null;
      state: null;
      legacy: ProjectRequirement | null;
    }
);
export type WorkbenchRepository<State = Json, Definition = Json> = {
  migrateLegacyRequirements(): void;
  listAvailableProjects(): {
    projectId: string;
    repositoryId: string;
    title: string;
    path: string;
  }[];
  create(input: CreateWorkbenchRequirement<State>): WorkbenchRequirement<State>;
  get(id: string, projectId?: string): WorkbenchRequirement<State> | null;
  list(projectId?: string): WorkbenchRequirement<State>[];
  delete(id: string, expectedRevision: number): boolean;
  updateState(id: string, expectedRevision: number, state: State): boolean;
  updateDetails(
    id: string,
    expectedRevision: number,
    details: { title: string; goal: string; state?: State }
  ): boolean;
  publishTemplate(input: {
    id: string;
    title: string;
    definition: Definition;
    expectedVersion?: number;
  }): WorkbenchTemplate<Definition>;
  getTemplate(id: string, version?: number): WorkbenchTemplate<Definition> | null;
  listTemplates(): WorkbenchTemplate<Definition>[];
};

const idSchema = z.string().trim().min(1).max(255);
const detailsSchema = z.object({
  title: z.string().trim().min(1).max(500),
  goal: z.string().trim().min(1).max(128_000),
});
const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const validModule = (path: string) =>
  !!path &&
  !/[:\\\u0000-\u001f\u007f]/u.test(path) &&
  path
    .split('/')
    .every(
      (segment) =>
        segment && segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git'
    );

// This is a persistence guard, not a substitute for the host checking the canonical
// Git root, resolving the baseline commit and validating branch names with Git itself.
const validBranch = (name: string) =>
  !!name &&
  name !== '@' &&
  name !== 'HEAD' &&
  !name.startsWith('refs/') &&
  !name.startsWith('-') &&
  !name.endsWith('.') &&
  !name.includes('..') &&
  !name.includes('@{') &&
  !/[\u0000-\u0020\u007f~^:?*[\\]/u.test(name) &&
  name
    .split('/')
    .every((segment) => !!segment && !segment.startsWith('.') && !segment.endsWith('.lock'));

const projectSchema = z.object({
  projectId: idSchema,
  repositoryId: idSchema,
  baselineCommit: z.string().regex(objectId),
  integrationBranch: z.string().max(255).refine(validBranch),
  targetBranch: z.string().max(255).refine(validBranch).optional(),
  modules: z.array(z.string().max(4096).refine(validModule)).max(256).optional(),
});

function localRepositories(db: Db, projectId?: string) {
  return db
    .select({
      projectId: projects.id,
      title: projects.name,
      repositoryId: workspaces.id,
      path: workspaces.path,
    })
    .from(projects)
    .innerJoin(workspaces, eq(projects.repositoryWorkspaceId, workspaces.id))
    .where(
      and(
        projectId === undefined ? undefined : eq(projects.id, projectId),
        isNull(projects.deletedAt),
        eq(workspaces.kind, 'repository'),
        eq(workspaces.location, 'local'),
        isNull(workspaces.sshConnectionId),
        eq(workspaces.observedStatus, 'present'),
        liveWorkspaces(),
        isNull(workspaces.deletionTombstone)
      )
    )
    .orderBy(projects.name, projects.id)
    .all()
    .flatMap((record) => (record.path?.trim() ? [{ ...record, path: record.path }] : []));
}

function snapshot(value: unknown) {
  // Optional TypeScript fields may be present with undefined (e.g. a delivery
  // without a candidate). Omit those keys as JSON does; do not silently coerce
  // undefined array entries or non-finite values to null.
  const omitUndefined = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(omitUndefined);
    if (
      entry === null ||
      typeof entry !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(entry))
    ) {
      return entry;
    }
    return Object.fromEntries(
      Object.entries(entry)
        .filter(([, nested]) => nested !== undefined)
        .map(([key, nested]) => [key, omitUndefined(nested)])
    );
  };
  return { version: '1' as const, value: jsonSchema.parse(omitUndefined(value)) };
}

type RequirementRow = typeof workbenchRequirements.$inferSelect;
type ProjectRow = typeof workbenchProjects.$inferSelect;

export function createWorkbenchRepository<State = Json, Definition = Json>(
  db: AppDb
): WorkbenchRepository<State, Definition> {
  function migrateLegacyRequirements() {
    // The compatibility path can still submit formal requirements while old workflows run.
    // A single transaction makes both inserts recoverable, and ignores existing projections.
    // Discovered worktrees are intentionally never read here: they are not formal requirements.
    const pending = db
      .select({ id: requirements.id })
      .from(requirements)
      .leftJoin(
        workbenchRequirements,
        eq(workbenchRequirements.legacyRequirementId, requirements.id)
      )
      .where(isNull(workbenchRequirements.id))
      .limit(1)
      .get();
    if (!pending) return;
    db.transaction(
      (tx) => {
        tx.run(sql`
        INSERT INTO workbench_requirements (id, legacy_requirement_id, created_at, updated_at)
        SELECT id, id, created_at, created_at FROM requirements
        WHERE NOT EXISTS (SELECT 1 FROM workbench_requirements AS w WHERE w.legacy_requirement_id = requirements.id)
      `);
        tx.run(sql`
        INSERT INTO workbench_projects (requirement_id, project_id, repository_id)
        SELECT r.id, r.project_id, p.repository_workspace_id
        FROM requirements AS r
        JOIN workbench_requirements AS w ON w.legacy_requirement_id = r.id
        LEFT JOIN projects AS p ON p.id = r.project_id
        WHERE NOT EXISTS (SELECT 1 FROM workbench_projects AS m WHERE m.requirement_id = w.id AND m.project_id = r.project_id)
      `);
      },
      { behavior: 'immediate' }
    );
  }

  function readRequirements(tx: Db, id?: string, projectId?: string) {
    const member = tx
      .select({ matched: workbenchProjects.requirementId })
      .from(workbenchProjects)
      .where(
        and(
          eq(workbenchProjects.requirementId, workbenchRequirements.id),
          projectId === undefined ? undefined : eq(workbenchProjects.projectId, projectId)
        )
      );
    // Read each potentially large workflow snapshot once, even when the
    // requirement can be opened from many projects.
    return tx
      .select()
      .from(workbenchRequirements)
      .where(
        and(
          id === undefined ? undefined : eq(workbenchRequirements.id, id),
          projectId === undefined ? undefined : exists(member)
        )
      )
      .orderBy(desc(workbenchRequirements.createdAt), workbenchRequirements.id)
      .all();
  }

  function decode(tx: Db, row: RequirementRow, members: ProjectRow[]): WorkbenchRequirement<State> {
    const { id, revision, createdAt, updatedAt } = row;
    const shared = { id, revision, createdAt, updatedAt };
    if (row.legacyRequirementId) {
      const legacy = getRequirement(tx, members[0].projectId, row.legacyRequirementId) ?? null;
      return {
        ...shared,
        kind: 'legacy',
        title: legacy?.title ?? '历史需求',
        goal: legacy?.requirement ?? '历史记录仍保留，但当前版本无法读取需求正文。',
        projects: members.map(({ projectId, repositoryId }) => ({
          projectId,
          repositoryId,
          baselineCommit: null,
          integrationBranch: null,
        })),
        strategy: null,
        template: null,
        state: null,
        legacy,
      };
    }
    if (
      !row.title ||
      !row.goal ||
      !row.strategy ||
      !row.templateId ||
      row.templateVersion === null ||
      !row.state
    ) {
      throw new Error('需求快照不可读取，请检查应用版本。');
    }
    return {
      ...shared,
      kind: 'workflow',
      title: row.title,
      goal: row.goal,
      projects: members.map((entry) =>
        projectSchema.parse({
          projectId: entry.projectId,
          repositoryId: entry.repositoryId,
          baselineCommit: entry.baselineCommit,
          integrationBranch: entry.integrationBranch,
          targetBranch: entry.targetBranch ?? undefined,
          modules: entry.modules?.paths,
        })
      ),
      strategy: row.strategy,
      template: { id: row.templateId, version: row.templateVersion },
      // Storage owns the JSON envelope; the caller owns the concrete workflow schema.
      state: row.state.value as State,
    };
  }

  function read(tx: Db, id?: string, projectId?: string) {
    const rows = readRequirements(tx, id, projectId);
    const ids = rows.map((row) => row.id);
    const grouped = new Map<string, ProjectRow[]>();
    // Bind counts stay well under SQLite's limit. Project filtering selects
    // requirements first; their other project associations remain visible.
    for (let offset = 0; offset < ids.length; offset += 500) {
      const members = tx
        .select()
        .from(workbenchProjects)
        .where(inArray(workbenchProjects.requirementId, ids.slice(offset, offset + 500)))
        .orderBy(workbenchProjects.projectId)
        .all();
      for (const row of members) {
        const group = grouped.get(row.requirementId);
        if (group) group.push(row);
        else grouped.set(row.requirementId, [row]);
      }
    }
    return rows.map((row) => {
      const members = grouped.get(row.id);
      if (!members) throw new Error('需求没有可读取的项目关联。');
      return decode(tx, row, members);
    });
  }

  function currentTemplate(tx: Db, id: string, version?: number) {
    return tx
      .select()
      .from(workbenchTemplates)
      .where(
        and(
          eq(workbenchTemplates.id, id),
          version === undefined ? undefined : eq(workbenchTemplates.version, version)
        )
      )
      .orderBy(desc(workbenchTemplates.version))
      .limit(1)
      .get();
  }

  function template(row: typeof workbenchTemplates.$inferSelect): WorkbenchTemplate<Definition> {
    if (!row.definition) throw new Error('模板版本不可读取，请检查应用版本。');
    return { ...row, definition: row.definition.value as Definition };
  }

  return {
    migrateLegacyRequirements,
    listAvailableProjects: () => localRepositories(db),
    create(input) {
      const id = idSchema.parse(input.id);
      const details = detailsSchema.parse(input);
      const bindings = z.array(projectSchema).min(1).max(256).parse(input.projects);
      const strategy = z.enum(['independent-branch', 'merge-to-target']).parse(input.strategy);
      const templateId = idSchema.parse(input.template.id);
      const templateVersion = z.number().int().positive().parse(input.template.version);
      const state = snapshot(input.state);
      return db.transaction(
        (tx) => {
          const old = tx
            .select({ id: requirements.id })
            .from(requirements)
            .where(eq(requirements.id, id))
            .get();
          if (old) throw new Error('该需求 ID 已被占用。');
          if (!currentTemplate(tx, templateId, templateVersion)?.definition) {
            throw new Error('指定的工作流模板版本不可用。');
          }
          const uniqueProjects = new Set<string>();
          const uniqueRepositories = new Set<string>();
          for (const binding of bindings) {
            if (
              uniqueProjects.has(binding.projectId) ||
              uniqueRepositories.has(binding.repositoryId)
            ) {
              throw new Error('同一项目或 Git 仓库不能重复绑定。');
            }
            uniqueProjects.add(binding.projectId);
            uniqueRepositories.add(binding.repositoryId);
            const [repo] = localRepositories(tx, binding.projectId);
            if (!repo || repo.repositoryId !== binding.repositoryId) {
              throw new Error('仅支持已就绪的本地 Git 仓库，或项目仓库已变更。');
            }
            const occupied = tx
              .select({ id: workbenchProjects.requirementId })
              .from(workbenchProjects)
              .where(
                and(
                  eq(workbenchProjects.repositoryId, binding.repositoryId),
                  eq(workbenchProjects.integrationBranch, binding.integrationBranch)
                )
              )
              .get();
            if (occupied) throw new Error('此仓库的需求集成分支已被其他需求占用。');
            if (
              strategy === 'merge-to-target' &&
              (!binding.targetBranch || binding.integrationBranch === binding.targetBranch)
            ) {
              throw new Error('合入交付必须指定不同于需求集成分支的目标分支。');
            }
            if (new Set(binding.modules).size !== (binding.modules?.length ?? 0)) {
              throw new Error('同一项目内不能重复选择服务模块目录。');
            }
          }
          const now = Date.now();
          tx.insert(workbenchRequirements)
            .values({
              id,
              ...details,
              templateId,
              templateVersion,
              strategy,
              state,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          tx.insert(workbenchProjects)
            .values(
              bindings.map(({ modules, ...binding }) => ({
                requirementId: id,
                ...binding,
                modules: modules === undefined ? null : { version: '1' as const, paths: modules },
              }))
            )
            .run();
          return read(tx, id)[0];
        },
        { behavior: 'immediate' }
      );
    },
    get(id, projectId) {
      migrateLegacyRequirements();
      return db.transaction((tx) => read(tx, id, projectId)[0] ?? null);
    },
    list(projectId) {
      migrateLegacyRequirements();
      return db.transaction((tx) => read(tx, undefined, projectId));
    },
    delete(id, expectedRevision) {
      return db.transaction(
        (tx) => {
          const record = readRequirements(tx, id)[0];
          if (!record || record.revision !== expectedRevision) return false;
          if (record.legacyRequirementId) {
            // Removing only the projection would resurrect it on the next compatibility read.
            tx.delete(requirements).where(eq(requirements.id, record.legacyRequirementId)).run();
          } else {
            tx.delete(workbenchRequirements).where(eq(workbenchRequirements.id, id)).run();
          }
          return true;
        },
        { behavior: 'immediate' }
      );
    },
    updateState(id, expectedRevision, state) {
      return (
        db
          .update(workbenchRequirements)
          .set({ state: snapshot(state), revision: expectedRevision + 1, updatedAt: Date.now() })
          .where(
            and(
              eq(workbenchRequirements.id, id),
              eq(workbenchRequirements.revision, expectedRevision),
              isNull(workbenchRequirements.legacyRequirementId)
            )
          )
          .run().changes === 1
      );
    },
    updateDetails(id, expectedRevision, input) {
      const details = detailsSchema.parse(input);
      const state = input.state === undefined ? undefined : snapshot(input.state);
      migrateLegacyRequirements();
      return db.transaction(
        (tx) => {
          const [record] = read(tx, id);
          if (!record || record.revision !== expectedRevision) return false;
          if (record.kind === 'legacy') {
            if (state) throw new Error('历史需求不支持修改编排状态。');
            if (!record.legacy) throw new Error('历史需求不可读取，请勿覆盖原记录。');
            updateRequirement(
              tx,
              projectRequirementSchema.parse({
                ...record.legacy,
                title: details.title,
                requirement: details.goal,
              })
            );
          }
          return (
            tx
              .update(workbenchRequirements)
              .set({
                ...(record.kind === 'workflow' ? { ...details, state } : {}),
                revision: expectedRevision + 1,
                updatedAt: Date.now(),
              })
              .where(
                and(
                  eq(workbenchRequirements.id, id),
                  eq(workbenchRequirements.revision, expectedRevision)
                )
              )
              .run().changes === 1
          );
        },
        { behavior: 'immediate' }
      );
    },
    publishTemplate(input) {
      const id = idSchema.parse(input.id);
      const title = detailsSchema.shape.title.parse(input.title);
      const definition = snapshot(input.definition);
      return db.transaction(
        (tx) => {
          const currentVersion = currentTemplate(tx, id)?.version ?? 0;
          if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
            throw new Error('模板已更新，请重新读取。');
          }
          const version = currentVersion + 1;
          const row = tx
            .insert(workbenchTemplates)
            .values({ id, version, title, definition, createdAt: Date.now() })
            .returning()
            .get();
          return template(row);
        },
        { behavior: 'immediate' }
      );
    },
    getTemplate(id, version) {
      const row = currentTemplate(db, id, version);
      return row ? template(row) : null;
    },
    listTemplates() {
      return db
        .select()
        .from(workbenchTemplates)
        .where(sql`${workbenchTemplates.version} = (
          SELECT max(t.version) FROM workbench_templates AS t WHERE t.id = ${workbenchTemplates.id}
        )`)
        .orderBy(workbenchTemplates.title, workbenchTemplates.id)
        .all()
        .map(template);
    },
  };
}
