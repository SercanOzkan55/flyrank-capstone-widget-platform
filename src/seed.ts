import { config } from './config';
import { db } from './db/store';
import { hashApiKey } from './middleware/auth';
import { widgetsService } from './services/widgets.service';
import { Tenant } from './types/models';

const makeTenant = (id: string, name: string, apiKey: string): Tenant => ({
  id,
  name,
  apiKeyHash: hashApiKey(apiKey),
  createdAt: new Date().toISOString(),
});

/**
 * Two tenants on purpose: tenant isolation is only provable when there is a
 * second tenant whose data the first one must not be able to reach.
 */
export const seedDatabase = (): { tenantA: Tenant; tenantB: Tenant } => {
  const tenantA = makeTenant('ten_acme', 'Acme Coffee Roasters', config.seedTenantAKey);
  const tenantB = makeTenant('ten_globex', 'Globex Consulting', config.seedTenantBKey);

  db.insertTenant(tenantA);
  db.insertTenant(tenantB);

  widgetsService.create(tenantA.id, {
    type: 'signup_form',
    title: 'Join the Acme newsletter',
    description: 'Roasting notes and early access to new beans. One email a month.',
    fields: [
      { name: 'name', label: 'Your name', type: 'text', required: true, maxLength: 80 },
      { name: 'email', label: 'Email address', type: 'email', required: true, maxLength: 160 },
    ],
    buttonText: 'Subscribe',
    successMessage: 'Welcome aboard. Check your inbox for a confirmation.',
    allowedOrigins: [`http://localhost:${config.customerSitePort}`],
    display: { theme: 'light', position: 'inline', delaySeconds: 0 },
    active: true,
  }, { id: 'wgt_demo_signup' });

  widgetsService.create(tenantA.id, {
    type: 'contact_form',
    title: 'Talk to our wholesale team',
    description: 'Tell us about your cafe and we will get back to you.',
    fields: [
      { name: 'name', label: 'Your name', type: 'text', required: true, maxLength: 80 },
      { name: 'email', label: 'Email address', type: 'email', required: true, maxLength: 160 },
      { name: 'phone', label: 'Phone', type: 'tel', required: false, maxLength: 20 },
      { name: 'message', label: 'How can we help?', type: 'textarea', required: true, maxLength: 800 },
    ],
    buttonText: 'Send enquiry',
    successMessage: 'Thanks. Our wholesale team will reply within two working days.',
    allowedOrigins: [],
    display: { theme: 'light', position: 'inline', delaySeconds: 0 },
    active: true,
  }, { id: 'wgt_demo_contact' });

  widgetsService.create(tenantB.id, {
    type: 'cta_popover',
    title: 'Book a free strategy call',
    description: 'Thirty minutes with a Globex consultant, no strings attached.',
    fields: [
      { name: 'email', label: 'Work email', type: 'email', required: true, maxLength: 160 },
    ],
    buttonText: 'Book my call',
    successMessage: 'Booked. We will send available slots shortly.',
    allowedOrigins: [],
    display: { theme: 'dark', position: 'bottom-right', delaySeconds: 3 },
    active: true,
  }, { id: 'wgt_demo_cta' });

  return { tenantA, tenantB };
};

const mask = (key: string): string => `${key.slice(0, 4)}${'*'.repeat(Math.max(0, key.length - 4))}`;

if (require.main === module) {
  db.reset();
  const { tenantA, tenantB } = seedDatabase();
  const widgets = [
    ...widgetsService.list(tenantA.id),
    ...widgetsService.list(tenantB.id),
  ];

  console.log('');
  console.log(`  seeded schema v${db.schemaVersion()}`);
  // Keys are printed masked: the full values live in .env, never in a log line.
  console.log(`  tenant A  ${tenantA.id}   ${tenantA.name}   key: ${mask(config.seedTenantAKey)}`);
  console.log(`  tenant B  ${tenantB.id}   ${tenantB.name}   key: ${mask(config.seedTenantBKey)}`);
  console.log('  (full keys: SEED_TENANT_A_API_KEY / SEED_TENANT_B_API_KEY in your .env)');
  console.log('');
  for (const widget of widgets) {
    console.log(`  ${widget.id}  ${widget.type.padEnd(12)}  ${widget.title}`);
  }
  console.log('');
  console.log('  Point the customer site at a widget id, then run: npm start');
  console.log('');
}
