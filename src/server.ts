import express from 'express';
import path from 'path';
import { createApp } from './app';
import { config } from './config';
import { db } from './db/store';
import { widgetBundle } from './widget/bundle';

/**
 * Two listeners, on purpose. The API is one origin; the "customer website" is a
 * different one. Cross-origin behaviour cannot be demonstrated from a single
 * port, and this is the cheapest honest way to get a second origin locally.
 */
const startCustomerSite = (): void => {
  const site = express();
  site.use(express.static(path.resolve(__dirname, '../customer-site')));
  site.listen(config.customerSitePort, () => {
    console.log(`  customer site  http://localhost:${config.customerSitePort}  (second origin)`);
  });
};

const app = createApp();

app.listen(config.port, () => {
  console.log('');
  console.log('  FlyRank Capstone - Embeddable Widget & Lead-Capture Platform');
  console.log(`  api            ${config.publicBaseUrl}`);
  console.log(`  dashboard      ${config.publicBaseUrl}/`);
  console.log(`  bundle         ${config.publicBaseUrl}/${widgetBundle.filename} (${widgetBundle.bytes} bytes)`);
  console.log(`  schema         v${db.schemaVersion()}`);
  console.log(`  geo mode       ${config.geo.mode}`);
  startCustomerSite();
  console.log('');
});
