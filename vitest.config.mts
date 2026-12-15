import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    // اختبارات تكامل PostgreSQL الحقيقية منفصلة عمدًا (P1.3): تُشغَّل عبر
    // `npm run test:postgres` بإعدادها الخاص وتتطلب قاعدة حقيقية — لا تدخل
    // في `npm test` (وحدة) الذي يعمل بلا قاعدة.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/cypress/**",
      "**/.{idea,git,cache,output,temp}/**",
      "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
      "__tests__/postgres/**",
      // (P2/S14) اختبارات الأمن HTTP بإعدادها المستقل — تشغّلها
      // npm run test:security-http على تطبيق مبنيّ وقاعدة حقيقية.
      "__tests__/security-http/**",
      // Hosted Chromium/PDF smoke has its own required CI job/config.
      "__tests__/print-visual/**",
    ],
    // CI-only progress markers: distinguish import/collection, execution, and
    // completion when a worker stalls. Preserve the normal GitHub reporters,
    // test selection, isolation, timeouts and failure semantics.
    ...(process.env.GITHUB_ACTIONS === "true" ? {
      reporters: ["default", "github-actions", {
        onTestModuleQueued(module: import("vitest/node").TestModule) {
          process.stdout.write(`[unit:queued] ${module.moduleId}\n`);
        },
        onTestModuleStart(module: import("vitest/node").TestModule) {
          process.stdout.write(`[unit:start] ${module.moduleId}\n`);
        },
        onTestModuleEnd(module: import("vitest/node").TestModule) {
          process.stdout.write(`[unit:end] ${module.moduleId}\n`);
        },
        onTestCaseReady(testCase: import("vitest/node").TestCase) {
          // Stable test ID, not parameter values or fixture contents.
          process.stdout.write(`[unit:case] ${testCase.id}\n`);
        },
      }] satisfies import("vitest/node").Reporter[] | (string | import("vitest/node").Reporter)[],
    } : {}),
    pool: "forks",
    fileParallelism: false,
    maxConcurrency: 1,
    forks: {
      singleFork: true,
    },
  },
});
