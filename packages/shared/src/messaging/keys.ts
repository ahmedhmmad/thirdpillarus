import type { MessagePurpose } from '../schemas/messaging';

/**
 * Versioned idempotency keys for the Phase 4c messages (call 2). The version is part of the key, so a cancelled message never
 * blocks a later valid one; cancelling takes every unsent row whose key starts with the prefix (up to and including the item id).
 */

/** `decisionNo` counts the decisions on the review item, undone ones included. */
export const decisionKey = (reviewItemId: string, decisionNo: number, purpose: MessagePurpose): string => `decision:${reviewItemId}:${decisionNo}:${purpose}`;
export const decisionPrefix = (reviewItemId: string): string => `decision:${reviewItemId}:`;

/** `scheduleVersion` is `distributions.schedule_version`; `date` is the local reminder date (YYYY-MM-DD). */
export const reminderKey = (distributionId: string, scheduleVersion: number, recipientId: string, date: string): string =>
  `remind:${distributionId}:v${scheduleVersion}:${recipientId}:${date}`;
export const reminderPrefix = (distributionId: string): string => `remind:${distributionId}:`;

/** `missingNo` counts the times this document was asked for again. */
export const documentKey = (documentId: string, missingNo: number): string => `doc:${documentId}:${missingNo}:additional_document`;
/** The email about a family's missing documents: one lists them all, so its key names the household and `documentPrefix` does not cancel it. */
export const documentsEmailKey = (householdId: string, emailNo: number): string => `${documentsEmailPrefix(householdId)}${emailNo}:additional_document:email`;
export const documentsEmailPrefix = (householdId: string): string => `docs:${householdId}:`;
export const documentPrefix = (documentId: string): string => `doc:${documentId}:`;
