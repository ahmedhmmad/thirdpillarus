import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mjml2html from 'mjml';
import { templateFileName, type StaffEmailTemplate } from '@bms/shared';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/shared/src/email-templates');
const cache = new Map<string, string>();

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function compiled(template: StaffEmailTemplate, locale: 'ar' | 'en'): Promise<string> {
  const file = templateFileName(template, locale);
  let html = cache.get(file);
  if (!html) {
    const out = await mjml2html(readFileSync(join(dir, file), 'utf8'), { validationLevel: 'strict' });
    html = out.html;
    cache.set(file, html);
  }
  return html;
}

/** Renders a staff template. Values are HTML-escaped; unknown placeholders are left empty. */
export async function renderStaffEmail(
  template: StaffEmailTemplate,
  locale: 'ar' | 'en',
  vars: Record<string, string | number | undefined>,
): Promise<{ html: string; text: string }> {
  const html = (await compiled(template, locale)).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => escapeHtml(String(vars[k] ?? '')));
  const text = html
    .replace(/<(style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>/gi, ' $1 ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
  return { html, text };
}
