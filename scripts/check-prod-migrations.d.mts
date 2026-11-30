export type MigrationFile = {
  file: string;
  version: string;
  name: string;
};

export function listMigrations(migrationsDir: string): MigrationFile[];
export const RPC_SOURCE_DIRS: string[];
export function extractRpcCalls(...sourceDirs: string[]): string[];
export function extractMigrationFunctions(migrationsDir: string): string[];
export function findMissingProdSchema(input: {
  expectedNames: string[];
  appliedNames: string[];
  expectedRpcs: string[];
  existingRpcs: string[];
}): {
  missingMigrations: string[];
  missingRpcs: string[];
};
