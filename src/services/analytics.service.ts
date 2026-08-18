import { submissionsRepository } from '../repositories/submissions.repository';
import { widgetsRepository } from '../repositories/widgets.repository';

export interface DashboardStats {
  totals: {
    widgets: number;
    submissions: number;
    spamBlocked: number;
    enriched: number;
    degradedEnrichment: number;
  };
  perWidget: {
    widgetId: string;
    title: string;
    submissions: number;
    lastSubmissionAt: string | null;
  }[];
  perDay: { date: string; submissions: number }[];
  perCountry: { countryCode: string; country: string; submissions: number }[];
  sideEffects: { delivered: number; pending: number; failed: number };
}

/** Aggregation queries for the owner dashboard, all scoped to one tenant. */
export const analyticsService = {
  forTenant(tenantId: string): DashboardStats {
    const widgets = widgetsRepository.listForTenant(tenantId);
    const submissions = submissionsRepository.listForTenant(tenantId);
    const spam = submissionsRepository.listSpamForTenant(tenantId);

    const perDayMap = new Map<string, number>();
    const perCountryMap = new Map<string, { country: string; count: number }>();
    const sideEffects = { delivered: 0, pending: 0, failed: 0 };

    for (const submission of submissions) {
      const day = submission.createdAt.slice(0, 10);
      perDayMap.set(day, (perDayMap.get(day) ?? 0) + 1);

      const code = submission.geo?.countryCode ?? 'ZZ';
      const label = submission.geo?.country ?? 'Unknown';
      const entry = perCountryMap.get(code) ?? { country: label, count: 0 };
      entry.count += 1;
      perCountryMap.set(code, entry);

      sideEffects[submission.sideEffect.status] += 1;
    }

    return {
      totals: {
        widgets: widgets.length,
        submissions: submissions.length,
        spamBlocked: spam.length,
        enriched: submissions.filter((s) => s.geo !== null).length,
        degradedEnrichment: submissions.filter((s) => s.geo === null).length,
      },
      perWidget: widgets.map((widget) => {
        const rows = submissionsRepository.listForWidget(widget.id);
        return {
          widgetId: widget.id,
          title: widget.title,
          submissions: rows.length,
          lastSubmissionAt: rows.length > 0 ? rows[0].createdAt : null,
        };
      }),
      perDay: [...perDayMap.entries()]
        .map(([date, count]) => ({ date, submissions: count }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      perCountry: [...perCountryMap.entries()]
        .map(([countryCode, value]) => ({
          countryCode,
          country: value.country,
          submissions: value.count,
        }))
        .sort((a, b) => b.submissions - a.submissions),
      sideEffects,
    };
  },
};
