import { z } from 'zod';

const fieldSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z][a-z0-9_]*$/i, 'field name must be alphanumeric/underscore'),
  label: z.string().min(1).max(80),
  type: z.enum(['text', 'email', 'textarea', 'tel']),
  required: z.boolean().default(false),
  maxLength: z.number().int().min(1).max(2000).default(200),
});

const displaySchema = z.object({
  theme: z.enum(['light', 'dark']).default('light'),
  position: z.enum(['inline', 'bottom-right', 'bottom-left']).default('inline'),
  delaySeconds: z.number().int().min(0).max(120).default(0),
});

/** Origins are compared as exact scheme://host:port strings, so validate shape. */
const originSchema = z
  .string()
  .max(200)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.origin === value;
    } catch {
      return false;
    }
  }, 'must be a bare origin such as http://localhost:5500');

export const createWidgetSchema = z.object({
  type: z.enum(['signup_form', 'contact_form', 'cta_popover']),
  title: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  fields: z.array(fieldSchema).min(1).max(10),
  buttonText: z.string().min(1).max(40).default('Submit'),
  successMessage: z.string().min(1).max(200).default('Thanks! We got your message.'),
  allowedOrigins: z.array(originSchema).max(20).default([]),
  display: displaySchema.default({ theme: 'light', position: 'inline', delaySeconds: 0 }),
  active: z.boolean().default(true),
});

export const updateWidgetSchema = createWidgetSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  'at least one field must be provided'
);

/** Reserved payload keys that are never treated as widget form fields. */
export const HONEYPOT_FIELD = 'website_url';
export const RENDER_TOKEN_FIELD = 'render_token';

export const submissionEnvelopeSchema = z.object({
  widgetId: z.string().min(1).max(64),
  data: z.record(z.string(), z.string().max(2000)),
  [HONEYPOT_FIELD]: z.string().max(200).optional(),
  [RENDER_TOKEN_FIELD]: z.string().max(200).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

export type CreateWidgetInput = z.infer<typeof createWidgetSchema>;
export type UpdateWidgetInput = z.infer<typeof updateWidgetSchema>;
export type SubmissionEnvelope = z.infer<typeof submissionEnvelopeSchema>;

export interface FieldIssue {
  field: string;
  message: string;
}

export const formatZodIssues = (error: z.ZodError): FieldIssue[] =>
  error.issues.map((issue) => ({
    field: issue.path.join('.') || '(body)',
    message: issue.message,
  }));
