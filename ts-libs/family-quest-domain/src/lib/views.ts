import type { FamilyQuestRequest, RevisionRecord } from './models';

export interface FamilyQuestRequestView {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly requesterId: string;
  readonly requestedAt: string;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly status: FamilyQuestRequest['status'];
  readonly resultReferences: readonly Record<string, unknown>[] | null;
  readonly errorSummary?: string;
  readonly updatedAt?: string;
  readonly processedAt?: string;
  readonly processorId?: string;
}

export interface FamilyQuestRevisionView {
  readonly id: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly revision: number;
  readonly previousRevision?: number;
  readonly operation: string;
  readonly actorMemberId?: string;
  readonly recordedAt?: string;
  readonly reason?: string;
  readonly revertible: boolean;
}

export function toFamilyQuestRequestView(
  request: FamilyQuestRequest,
): FamilyQuestRequestView {
  return {
    id: request.id,
    type: request.type,
    payload: request.payload,
    requesterId: request.requesterId,
    requestedAt: request.requestedAt,
    status: request.status,
    resultReferences: request.resultReferences,
    ...(request.targetEntityId === undefined
      ? {}
      : { targetEntityId: request.targetEntityId }),
    ...(request.targetVersion === undefined
      ? {}
      : { targetVersion: request.targetVersion }),
    ...(request.errorSummary === undefined
      ? {}
      : { errorSummary: request.errorSummary }),
    ...(request.updatedAt === undefined
      ? {}
      : { updatedAt: request.updatedAt }),
    ...(request.processedAt === undefined
      ? {}
      : { processedAt: request.processedAt }),
    ...(request.processorId === undefined
      ? {}
      : { processorId: request.processorId }),
  };
}

export function toFamilyQuestRevisionView(
  revision: RevisionRecord,
): FamilyQuestRevisionView {
  return {
    id: revision.id,
    entityType: revision.entityType,
    entityId: revision.entityId,
    revision: revision.newVersion,
    operation: revision.operation,
    revertible: revision.snapshot !== null,
    ...(revision.previousVersion === undefined
      ? {}
      : { previousRevision: revision.previousVersion }),
    ...(revision.actorId === undefined
      ? {}
      : { actorMemberId: revision.actorId }),
    ...(revision.occurredAt === undefined
      ? {}
      : { recordedAt: revision.occurredAt }),
    ...(revision.reason === undefined ? {} : { reason: revision.reason }),
  };
}
