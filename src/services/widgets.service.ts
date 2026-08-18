import crypto from 'crypto';
import { config, WIDGET_BUNDLE_VERSION } from '../config';
import { ApiError } from '../middleware/errors';
import { widgetsRepository } from '../repositories/widgets.repository';
import { Widget } from '../types/models';
import { CreateWidgetInput, UpdateWidgetInput } from '../validation/schemas';

const newWidgetId = (): string => `wgt_${crypto.randomBytes(6).toString('hex')}`;

export const embedSnippetFor = (widget: Widget): string =>
  `<script src="${config.publicBaseUrl}/widget.${WIDGET_BUNDLE_VERSION}.js?id=${widget.id}" async></script>`;

export const widgetsService = {
  /**
   * `options.id` exists only for the seeder, so the README, the demo page and
   * the probes can reference stable widget ids instead of random ones.
   */
  create(tenantId: string, input: CreateWidgetInput, options?: { id?: string }): Widget {
    const now = new Date().toISOString();
    const widget: Widget = {
      id: options?.id ?? newWidgetId(),
      tenantId,
      type: input.type,
      title: input.title,
      description: input.description,
      fields: input.fields,
      buttonText: input.buttonText,
      successMessage: input.successMessage,
      allowedOrigins: input.allowedOrigins,
      display: input.display,
      configVersion: 1,
      active: input.active,
      createdAt: now,
      updatedAt: now,
    };
    return widgetsRepository.create(widget);
  },

  list(tenantId: string): Widget[] {
    return widgetsRepository.listForTenant(tenantId);
  },

  get(tenantId: string, widgetId: string): Widget {
    const widget = widgetsRepository.findByIdForTenant(widgetId, tenantId);
    // A widget owned by another tenant is reported as missing, never as forbidden:
    // a 403 would confirm that the id exists.
    if (!widget) throw ApiError.notFound(`Widget ${widgetId} not found`);
    return widget;
  },

  update(tenantId: string, widgetId: string, input: UpdateWidgetInput): Widget {
    const existing = this.get(tenantId, widgetId);
    const updated: Widget = {
      ...existing,
      ...input,
      display: input.display ? { ...existing.display, ...input.display } : existing.display,
      fields: input.fields ?? existing.fields,
      allowedOrigins: input.allowedOrigins ?? existing.allowedOrigins,
      // Bumping the version is what invalidates every cached config copy.
      configVersion: existing.configVersion + 1,
      updatedAt: new Date().toISOString(),
    };
    return widgetsRepository.update(updated);
  },

  remove(tenantId: string, widgetId: string): void {
    const existing = this.get(tenantId, widgetId);
    widgetsRepository.remove(existing.id);
  },

  /** Public config lookup used by the widget script. */
  getPublic(widgetId: string): Widget {
    const widget = widgetsRepository.findPublicById(widgetId);
    if (!widget) throw ApiError.notFound(`Widget ${widgetId} not found`);
    if (!widget.active) throw ApiError.notFound(`Widget ${widgetId} is not active`);
    return widget;
  },
};
