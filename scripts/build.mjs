import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const templatePath = path.join(rootDir, 'src/ui/template.html');
const stylesPath = path.join(rootDir, 'src/ui/styles.css');
const uiHtmlOutPath = path.join(distDir, 'ui.html');

const isWatch = process.argv.includes('--watch');

async function assembleUiHtml(bundledJs) {
  const [template, css] = await Promise.all([
    fs.readFile(templatePath, 'utf8'),
    fs.readFile(stylesPath, 'utf8'),
  ]);

  const safeCss = css.replace(/<\/style/gi, '<\\/style');
  const safeJs = bundledJs.replace(/<\/script/gi, '<\\/script');

  const html = template
    .replace('<!-- INLINE_STYLE -->', () => `<style>\n${safeCss}\n</style>`)
    .replace('<!-- INLINE_SCRIPT -->', () => `<script>\n${safeJs}\n</script>`);

  await fs.mkdir(distDir, { recursive: true });
  await fs.writeFile(uiHtmlOutPath, html, 'utf8');
}

const uiHtmlPlugin = {
  name: 'inline-ui-html',
  setup(build) {
    build.onEnd(async (result) => {
      if (result.errors.length > 0) {
        return;
      }
      const jsFile = result.outputFiles?.find((file) => file.path.endsWith('.js')) ?? result.outputFiles?.[0];
      if (!jsFile) {
        throw new Error('UI 번들 출력 파일을 찾지 못했습니다.');
      }
      await assembleUiHtml(jsFile.text);
      console.log(`[build] wrote ${path.relative(rootDir, uiHtmlOutPath)}`);
    });
  },
};

const mainConfig = {
  entryPoints: [path.join(rootDir, 'src/main/main.ts')],
  outfile: path.join(distDir, 'main.js'),
  bundle: true,
  format: 'iife',
  target: 'es2017',
  platform: 'browser',
  logLevel: 'info',
};

const uiConfig = {
  entryPoints: [path.join(rootDir, 'src/ui/ui.ts')],
  outfile: path.join(distDir, 'ui.js'),
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2020',
  platform: 'browser',
  logLevel: 'info',
  plugins: [uiHtmlPlugin],
};

async function run() {
  await fs.mkdir(distDir, { recursive: true });

  if (!isWatch) {
    await Promise.all([esbuild.build(mainConfig), esbuild.build(uiConfig)]);
    return;
  }

  const [mainCtx, uiCtx] = await Promise.all([
    esbuild.context(mainConfig),
    esbuild.context(uiConfig),
  ]);

  await Promise.all([mainCtx.watch(), uiCtx.watch()]);

  const fsNative = await import('node:fs');
  let timer = null;
  const triggerUiRebuild = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      uiCtx.rebuild().catch((err) => {
        console.error('[watch] ui rebuild failed:', err);
      });
    }, 50);
  };

  const watcherTemplate = fsNative.watch(templatePath, triggerUiRebuild);
  const watcherStyles = fsNative.watch(stylesPath, triggerUiRebuild);

  const shutdown = async () => {
    watcherTemplate.close();
    watcherStyles.close();
    await Promise.all([mainCtx.dispose(), uiCtx.dispose()]);
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  console.log('[watch] watching main, ui, template.html, styles.css...');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
