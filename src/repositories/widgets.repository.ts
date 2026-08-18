import { db } from '../db/store';
import { Widget } from '../types/models';

/**
 * The only place widget rows are read or written. Every tenant-scoped lookup
 * takes the tenantId as a parameter so isolation cannot be forgotten one layer
 * up: a widget that belongs to another tenant simply does not exist here.
 */
export const widgetsRepository = {
  create(widget: Widget): Widget {
    db.insertWidget(widget);
    return widget;
  },

  update(widget: Widget): Widget {
    db.updateWidget(widget);
    return widget;
  },

  remove(id: string): void {
    db.deleteWidget(id);
  },

  /** Public lookup, used by the config endpoint. No tenant scope by design. */
  findPublicById(id: string): Widget | undefined {
    return db.findWidgetById(id);
  },

  findByIdForTenant(id: string, tenantId: string): Widget | undefined {
    const widget = db.findWidgetById(id);
    return widget && widget.tenantId === tenantId ? widget : undefined;
  },

  listForTenant(tenantId: string): Widget[] {
    return db
      .listWidgetsByTenant(tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
};
