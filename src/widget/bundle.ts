import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { WIDGET_BUNDLE_VERSION } from '../config';

const SOURCE_FILE = path.resolve(__dirname, '../../assets/widget.js');

/**
 * The widget bundle is read once at boot and fingerprinted. Content that never
 * changes behind a URL that changes on release is what makes an immutable
 * one-year cache safe.
 */
const source = fs.readFileSync(SOURCE_FILE, 'utf8');
const hash = crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);

export const widgetBundle = {
  version: WIDGET_BUNDLE_VERSION,
  filename: `widget.${WIDGET_BUNDLE_VERSION}.js`,
  source,
  etag: `"${WIDGET_BUNDLE_VERSION}-${hash}"`,
  bytes: Buffer.byteLength(source, 'utf8'),
};
