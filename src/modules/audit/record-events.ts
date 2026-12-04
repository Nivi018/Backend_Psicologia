import type { Database } from '../../db/index.js';
import { auditEvents } from '../../db/schema.js';

export type RecordAction = 'record.create' | 'record.initial_open' | 'record.read' | 'record.list' | 'record.update' | 'record.archive';

export async function auditRecordAccess(
  db: Pick<Database, 'insert'>,
  actorId: string,
  action: RecordAction,
  resourceIds: readonly (string | null)[],
  outcome: 'allowed' | 'denied',
  sourceAssignmentId?: string,
) {
  await db.insert(auditEvents).values(resourceIds.map((resourceId) => ({
    actorId,
    action,
    resourceType: 'record',
    resourceId,
    outcome,
    sourceAssignmentId,
  })));
}
