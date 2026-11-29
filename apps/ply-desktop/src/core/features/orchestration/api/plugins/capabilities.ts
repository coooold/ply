// Keep capability identities separate from their schemas and host implementations.
// The metadata-only plugin catalog can import these without importing handlers.
export const ARTIFACT_READ = Object.freeze({ id: 'artifact.read', major: 1 } as const);
export const ARTIFACT_PUBLISH = Object.freeze({ id: 'artifact.publish', major: 1 } as const);
export const AUTHORING_DRAFT = Object.freeze({ id: 'authoring.draft', major: 1 } as const);
export const REPO_TASK = Object.freeze({ id: 'repo.task', major: 1 } as const);
export const REPO_TASK_COMMIT = Object.freeze({ id: 'repo.task-commit', major: 1 } as const);
export const REPO_INTEGRATE = Object.freeze({ id: 'repo.integrate', major: 1 } as const);
export const VERIFICATION_RUN = Object.freeze({ id: 'verification.run', major: 1 } as const);
export const DELIVERY_INSPECT = Object.freeze({ id: 'delivery.inspect', major: 1 } as const);
