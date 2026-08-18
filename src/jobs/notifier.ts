import { config } from '../config';
import { Submission, Widget } from '../types/models';

/**
 * The confirmation email / webhook. Deliberately fallible: a demo can flip
 * `notifierControl.forceFailure` to prove that the submission still succeeds.
 */
export const notifierControl = {
  forceFailure: false,
  delivered: [] as { submissionId: string; channel: string; to: string | null }[],
  reset(): void {
    this.forceFailure = false;
    this.delivered = [];
  },
};

const recipientOf = (submission: Submission): string | null => {
  const entry = Object.entries(submission.data).find(([key, value]) =>
    key.toLowerCase().includes('email') && value.includes('@')
  );
  return entry ? entry[1] : null;
};

export const deliverSideEffect = async (
  submission: Submission,
  widget: Widget
): Promise<void> => {
  if (notifierControl.forceFailure) {
    throw new Error('side effect provider unavailable (forced)');
  }

  const to = recipientOf(submission);

  if (config.sideEffect.mode === 'webhook' && config.sideEffect.webhookUrl) {
    const res = await fetch(config.sideEffect.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        submissionId: submission.id,
        widgetId: widget.id,
        widgetTitle: widget.title,
        receivedAt: submission.createdAt,
      }),
    });
    if (!res.ok) throw new Error(`webhook responded ${res.status}`);
  } else {
    // Console "mail catcher". Note that submission.data is not logged: lead
    // content is customer data and stays out of the log stream.
    console.log(
      `[email] confirmation for widget "${widget.title}" -> ${to ?? '(no email field)'} (submission ${submission.id})`
    );
  }

  notifierControl.delivered.push({ submissionId: submission.id, channel: config.sideEffect.mode, to });
};
