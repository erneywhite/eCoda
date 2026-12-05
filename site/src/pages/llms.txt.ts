import type { APIRoute } from 'astro';
import { strings } from '../i18n/strings';
import { buildVersion, KOFI, REPO } from '../lib/release';

// llms.txt — короткая выжимка о проекте для ИИ-ассистентов (llmstxt.org).
// Собирается из тех же текстов, что и страница, чтобы не расходиться с ней.
// shortcut: список возможностей добавить вместе с текстами страницы (по новому README).
export const GET: APIRoute = ({ site }) => {
  const t = strings.en;
  const v = buildVersion();
  const gh = `https://github.com/${REPO}`;
  const faq = t.faq.items.length ? `\n## FAQ\n\n${t.faq.items.map((f) => `### ${f.q}\n\n${f.a}`).join('\n\n')}\n` : '';
  const md = `# eCoda

> ${t.description}

eCoda is a free, open-source (AGPL-3.0) desktop client for YouTube Music. Latest version: ${v}.

- Platforms: Windows 10/11 (x64); macOS 13 or newer on Apple Silicon.
- Needs a browser where you are signed in to YouTube; YouTube Premium is recommended.
- Unofficial client, not affiliated with YouTube or Google.

## Links

- [Website](${site ? new URL('/', site).href : gh})
- [Source code and documentation](${gh})
- [Latest release downloads](${gh}/releases/latest)
- [Support the author on Ko-fi](${KOFI})
${faq}`;
  return new Response(md, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
