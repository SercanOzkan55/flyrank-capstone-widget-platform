import { db } from '../db/store';
import { SpamEvent, Submission } from '../types/models';

export const submissionsRepository = {
  create(submission: Submission): Submission {
    db.insertSubmission(submission);
    return submission;
  },

  update(submission: Submission): Submission {
    db.updateSubmission(submission);
    return submission;
  },

  findById(id: string): Submission | undefined {
    return db.findSubmissionById(id);
  },

  findByIdempotencyKey(key: string): Submission | undefined {
    return db.findSubmissionByIdempotencyKey(key);
  },

  listForTenant(tenantId: string): Submission[] {
    return db
      .listSubmissionsByTenant(tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  listForWidget(widgetId: string): Submission[] {
    return db
      .listSubmissionsByWidget(widgetId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  recordSpam(event: SpamEvent): void {
    db.insertSpamEvent(event);
  },

  listSpamForTenant(tenantId: string): SpamEvent[] {
    return db.listSpamEventsByTenant(tenantId);
  },
};
